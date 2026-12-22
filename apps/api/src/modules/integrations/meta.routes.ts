import type { FastifyInstance } from 'fastify'
import axios from 'axios'
import { prisma } from '../../lib/prisma'

const META_APP_ID = process.env.META_APP_ID!
const META_APP_SECRET = process.env.META_APP_SECRET!
const INSTAGRAM_APP_ID = process.env.INSTAGRAM_APP_ID!
const INSTAGRAM_APP_SECRET = process.env.INSTAGRAM_APP_SECRET!
const API_URL = process.env.API_URL!
const FRONTEND_URL = process.env.FRONTEND_URL!

// Troca code por token de curta duração, depois converte para longa duração (60 dias)
async function exchangeCodeForLongLivedToken(code: string, redirectUri: string): Promise<string> {
  const shortRes = await axios.get('https://graph.facebook.com/v21.0/oauth/access_token', {
    params: {
      client_id: META_APP_ID,
      client_secret: META_APP_SECRET,
      redirect_uri: redirectUri,
      code,
    },
  })
  console.log('[META-OAUTH] short token response:', JSON.stringify(shortRes.data).slice(0, 200))
  const shortToken: string = shortRes.data.access_token

  const longRes = await axios.get('https://graph.facebook.com/v21.0/oauth/access_token', {
    params: {
      grant_type: 'fb_exchange_token',
      client_id: META_APP_ID,
      client_secret: META_APP_SECRET,
      fb_exchange_token: shortToken,
    },
  })
  return longRes.data.access_token
}

type InstagramLoginResult = {
  accessToken: string
  igUserId: string
  username?: string
  name?: string
}

// Fluxo "Instagram API with Instagram Login" — endpoints e app separados do Facebook Login clássico.
// instagram_business_basic/instagram_business_manage_messages só funcionam por aqui (aprovados
// no App Review de 03/08/2026, mas o dialog do Facebook rejeita esses nomes como "Invalid Scopes").
async function exchangeInstagramLoginCode(code: string, redirectUri: string): Promise<InstagramLoginResult> {
  const shortRes = await axios.post(
    'https://api.instagram.com/oauth/access_token',
    new URLSearchParams({
      client_id: INSTAGRAM_APP_ID,
      client_secret: INSTAGRAM_APP_SECRET,
      grant_type: 'authorization_code',
      redirect_uri: redirectUri,
      code,
    })
  )
  const shortToken: string = shortRes.data.access_token

  const longRes = await axios.get('https://graph.instagram.com/access_token', {
    params: {
      grant_type: 'ig_exchange_token',
      client_secret: INSTAGRAM_APP_SECRET,
      access_token: shortToken,
    },
  })
  const accessToken: string = longRes.data.access_token

  // O `user_id` da troca de token (acima) é o "Instagram-scoped ID" desse produto — NÃO é o
  // mesmo ID que a Meta manda em entry[0].id/recipient.id nos webhooks. O ID que bate com o
  // webhook é o campo `user_id` retornado por /me (confirmado via teste real em produção:
  // GET graph.instagram.com/v21.0/me?fields=id,user_id retorna id="277..." e user_id="1784...",
  // e é o "1784..." que chega no payload do webhook).
  const meRes = await axios.get('https://graph.instagram.com/v21.0/me', {
    params: { fields: 'user_id,username,name', access_token: accessToken },
  })
  const igUserId: string = String(meRes.data.user_id)
  const username: string | undefined = meRes.data?.username
  const name: string | undefined = meRes.data?.name

  return { accessToken, igUserId, username, name }
}

type MetaPage = {
  id: string
  name: string
  access_token: string
  instagram_business_account?: { id: string; name: string; username: string; profile_picture_url?: string }
}

// Busca páginas do Facebook e conta Instagram vinculada
async function getPagesWithInstagram(userToken: string): Promise<MetaPage[]> {
  // Loga info do usuário para diagnóstico
  let userName = 'desconhecido'
  try {
    const meRes = await axios.get('https://graph.facebook.com/v21.0/me', {
      params: { access_token: userToken, fields: 'id,name' },
    })
    userName = meRes.data?.name || meRes.data?.id || 'desconhecido'
    console.log('[META-OAUTH] me:', JSON.stringify(meRes.data))
  } catch (e: any) {
    console.log('[META-OAUTH] me error:', e?.response?.data || e?.message)
  }

  const pageFields = 'id,name,access_token,instagram_business_account{id,name,username,profile_picture_url}'
  const pagesMap = new Map<string, MetaPage>()

  // 1. Páginas com admin direto
  try {
    const res = await axios.get('https://graph.facebook.com/v21.0/me/accounts', {
      params: { access_token: userToken, fields: pageFields },
    })
    console.log('[META-OAUTH] /me/accounts raw:', JSON.stringify(res.data))
    for (const p of (res.data.data || [])) pagesMap.set(p.id, p)
  } catch (e: any) {
    console.log('[META-OAUTH] /me/accounts error:', e?.response?.data || e?.message)
  }

  // 2. Páginas via portfólios empresariais (Business Manager)
  try {
    const bizRes = await axios.get('https://graph.facebook.com/v21.0/me/businesses', {
      params: { access_token: userToken, fields: 'id,name' },
    })
    console.log('[META-OAUTH] /me/businesses raw:', JSON.stringify(bizRes.data).slice(0, 400))
    for (const biz of (bizRes.data?.data || [])) {
      try {
        const ownedRes = await axios.get(`https://graph.facebook.com/v21.0/${biz.id}/owned_pages`, {
          params: { access_token: userToken, fields: pageFields },
        })
        console.log(`[META-OAUTH] business ${biz.name} owned_pages:`, JSON.stringify(ownedRes.data).slice(0, 400))
        for (const p of (ownedRes.data?.data || [])) {
          if (!pagesMap.has(p.id)) pagesMap.set(p.id, p)
        }
      } catch (e: any) {
        console.log(`[META-OAUTH] owned_pages error for ${biz.id}:`, e?.response?.data || e?.message)
      }
      try {
        const clientRes = await axios.get(`https://graph.facebook.com/v21.0/${biz.id}/client_pages`, {
          params: { access_token: userToken, fields: pageFields },
        })
        console.log(`[META-OAUTH] business ${biz.name} client_pages:`, JSON.stringify(clientRes.data).slice(0, 400))
        for (const p of (clientRes.data?.data || [])) {
          if (!pagesMap.has(p.id)) pagesMap.set(p.id, p)
        }
      } catch (e: any) {
        console.log(`[META-OAUTH] client_pages error for ${biz.id}:`, e?.response?.data || e?.message)
      }
    }
  } catch (e: any) {
    console.log('[META-OAUTH] /me/businesses error:', e?.response?.data || e?.message)
  }

  const pages = Array.from(pagesMap.values())
  console.log(`[META-OAUTH] total páginas encontradas para "${userName}":`, pages.length)
  return pages
}

// Inscreve a conta IG (fluxo "Instagram API with Instagram Login") para receber webhooks.
// Diferente do fluxo via Pagina/Facebook, aqui a inscricao e feita no graph.instagram.com
// usando o ID da conta IG e o token de usuario do Instagram (sem pageId).
async function setupInstagramLoginWebhook(igAccountId: string, accessToken: string, channelId: string) {
  const webhookUrl = `${API_URL}/webhooks/meta/${channelId}`
  try {
    const res = await axios.post(
      `https://graph.instagram.com/v21.0/${igAccountId}/subscribed_apps`,
      null,
      { params: { subscribed_fields: 'messages', access_token: accessToken } }
    )
    console.log(`[META-OAUTH][IG-LOGIN] Webhook inscrito para igUserId ${igAccountId} -> ${webhookUrl}:`, JSON.stringify(res.data))
  } catch (err: any) {
    console.error('[META-OAUTH][IG-LOGIN] Erro ao inscrever webhook:', err?.response?.data || err?.message)
  }
}

export async function metaIntegrationRoutes(app: FastifyInstance) {
  // Inicia fluxo OAuth — redireciona para Meta Login
  // GET /integrations/meta/connect?token=JWT&type=instagram|facebook
  app.get('/integrations/meta/connect', async (req, reply) => {
    const { token, type } = req.query as { token?: string; type?: string }
    if (!token) return reply.status(400).send({ error: 'Token JWT obrigatório' })

    const redirectUri = `${API_URL}/integrations/meta/callback`
    const state = Buffer.from(JSON.stringify({ token, type: type || 'instagram' })).toString('base64url')

    // Instagram usa o produto "Instagram API with Instagram Login" (app separado, endpoints
    // instagram.com) — o dialog clássico do Facebook rejeita os scopes aprovados no App Review
    // (instagram_business_basic/instagram_business_manage_messages) como "Invalid Scopes".
    if (type === 'instagram') {
      const authUrl = new URL('https://www.instagram.com/oauth/authorize')
      authUrl.searchParams.set('client_id', INSTAGRAM_APP_ID)
      authUrl.searchParams.set('redirect_uri', redirectUri)
      authUrl.searchParams.set('scope', 'instagram_business_basic,instagram_business_manage_messages')
      authUrl.searchParams.set('state', state)
      authUrl.searchParams.set('response_type', 'code')
      return reply.redirect(authUrl.toString())
    }

    const scope = 'pages_show_list,pages_messaging,pages_manage_metadata,instagram_basic,instagram_manage_messages,business_management'
    const authUrl = new URL('https://www.facebook.com/v21.0/dialog/oauth')
    authUrl.searchParams.set('client_id', META_APP_ID)
    authUrl.searchParams.set('redirect_uri', redirectUri)
    authUrl.searchParams.set('scope', scope)
    authUrl.searchParams.set('state', state)
    authUrl.searchParams.set('response_type', 'code')

    return reply.redirect(authUrl.toString())
  })

  // Callback OAuth — Meta redireciona aqui com o code
  // GET /integrations/meta/callback?code=...&state=...
  app.get('/integrations/meta/callback', async (req, reply) => {
    const { code, state, error } = req.query as Record<string, string>

    if (error) {
      return reply.redirect(`${FRONTEND_URL}/settings?meta_error=${encodeURIComponent(error)}`)
    }

    let jwtToken: string
    let channelType: string
    try {
      const decoded = JSON.parse(Buffer.from(state, 'base64url').toString())
      jwtToken = decoded.token
      channelType = decoded.type || 'instagram'
    } catch {
      return reply.redirect(`${FRONTEND_URL}/settings?meta_error=invalid_state`)
    }

    // Verifica o token: tenta JWT primeiro, depois refreshToken no banco
    let userId: string
    try {
      // 1. Tenta como accessToken JWT (pode estar próximo de expirar — aceita até 5 min extra)
      try {
        const payload = app.jwt.verify(jwtToken, { clockTolerance: 300 }) as { sub: string }
        userId = payload.sub
      } catch {
        // 2. Fallback: tenta como refreshToken no banco (7 dias)
        const session = await prisma.session.findUnique({
          where: { refreshToken: jwtToken },
          select: { userId: true, expiresAt: true },
        })
        if (!session || session.expiresAt <= new Date()) {
          console.log('[META-OAUTH] token inválido — nem JWT nem refreshToken válido')
          return reply.redirect(`${FRONTEND_URL}/settings?meta_error=invalid_token`)
        }
        userId = session.userId
      }
    } catch {
      return reply.redirect(`${FRONTEND_URL}/settings?meta_error=invalid_token`)
    }

    const member = await prisma.workspaceMember.findFirst({ where: { userId }, orderBy: { createdAt: 'asc' } })
    if (!member) return reply.redirect(`${FRONTEND_URL}/settings?meta_error=workspace_not_found`)
    const workspaceId = member.workspaceId

    const redirectUri = `${API_URL}/integrations/meta/callback`

    if (channelType === 'instagram') {
      try {
        const ig = await exchangeInstagramLoginCode(code, redirectUri)
        const existing = await prisma.channel.findFirst({
          where: { workspaceId, type: 'INSTAGRAM', config: { path: ['igAccountId'], equals: ig.igUserId } },
        })
        const configData = {
          authFlow: 'instagram-login',
          accessToken: ig.accessToken,
          igAccountId: ig.igUserId,
          igUsername: ig.username,
          igName: ig.name,
          tokenExpiresAt: new Date(Date.now() + 60 * 24 * 60 * 60 * 1000).toISOString(),
        }
        let igChannelId: string
        if (!existing) {
          const created = await prisma.channel.create({
            data: {
              workspaceId,
              type: 'INSTAGRAM',
              name: ig.username ? `@${ig.username}` : (ig.name || 'Instagram'),
              config: configData,
            },
          })
          igChannelId = created.id
        } else {
          await prisma.channel.update({
            where: { id: existing.id },
            data: {
              isActive: true,
              // Atualiza também o nome do cartão com o @ atual da conta (a conta pode ter mudado de @).
              ...(ig.username || ig.name ? { name: ig.username ? `@${ig.username}` : ig.name } : {}),
              config: { ...(existing.config as any), ...configData },
            },
          })
          igChannelId = existing.id
        }
        // Inscreve o webhook da conta IG para este app receber os DMs (fluxo instagram-login).
        await setupInstagramLoginWebhook(ig.igUserId, ig.accessToken, igChannelId)
        const igLabel = ig.username ? `@${ig.username}` : (ig.name || 'Instagram')
        const successMsg = existing ? `Canal reconectado e reativado: ${igLabel}` : `Novo canal conectado: ${igLabel}`
        return reply.redirect(`${FRONTEND_URL}/settings?meta_success=${encodeURIComponent(successMsg)}`)
      } catch (err: any) {
        const igError = err?.response?.data?.error_message || err?.response?.data?.error?.message
        console.error(
          '[META-OAUTH][IG-LOGIN] Erro:', err?.response?.data?.error_type, '—', igError || err?.message,
          '| raw:', err?.response?.data || err?.message
        )
        return reply.redirect(`${FRONTEND_URL}/settings?meta_error=${encodeURIComponent(igError || 'Não foi possível conectar o Instagram')}`)
      }
    }

    try {
      const longToken = await exchangeCodeForLongLivedToken(code, redirectUri)
      const pages = await getPagesWithInstagram(longToken)
      console.log('[META-OAUTH] páginas encontradas:', JSON.stringify(pages).slice(0, 800))

      if (pages.length === 0) {
        // Diagnóstico detalhado
        try {
          const [permRes, meRes] = await Promise.all([
            axios.get('https://graph.facebook.com/v21.0/me/permissions', { params: { access_token: longToken } }),
            axios.get('https://graph.facebook.com/v21.0/me', { params: { access_token: longToken, fields: 'id,name' } }),
          ])
          const granted = (permRes.data?.data || []).filter((p: any) => p.status === 'granted').map((p: any) => p.permission)
          const meUser = meRes.data?.name || meRes.data?.id || 'desconhecido'
          console.log('[META-OAUTH] diagnóstico — usuário:', meUser, '| permissões:', granted.join(', '))
          const hasPages = granted.includes('pages_show_list')
          const errMsg = hasPages
            ? `Nenhuma Página encontrada para o usuário "${meUser}". Você precisa ser ADMINISTRADOR da Página no Facebook. Acesse facebook.com/[sua-pagina] → Configurações → Funções da Página e verifique se sua conta é Admin.`
            : `Permissão "pages_show_list" não concedida para "${meUser}". Tente conectar novamente e autorize TODAS as permissões.`
          return reply.redirect(`${FRONTEND_URL}/settings?meta_error=${encodeURIComponent(errMsg)}`)
        } catch {
          return reply.redirect(`${FRONTEND_URL}/settings?meta_error=${encodeURIComponent('Nenhuma Página do Facebook encontrada. Você precisa ser ADMINISTRADOR da Página (não apenas seguidor).')}`)
        }
      }

      const created: string[] = []
      const reconnected: string[] = []
      for (const page of pages) {
        // Troca o page token curto por um de longa duração usando o userToken longo
        const longPageToken = await getLongLivedPageToken(page.access_token, longToken)

        if (channelType === 'instagram' && page.instagram_business_account) {
          const ig = page.instagram_business_account
          const existing = await prisma.channel.findFirst({
            where: { workspaceId, type: 'INSTAGRAM', config: { path: ['igAccountId'], equals: ig.id } },
          })
          if (!existing) {
            const channel = await prisma.channel.create({
              data: {
                workspaceId,
                type: 'INSTAGRAM',
                name: ig.username ? `@${ig.username}` : (ig.name || 'Instagram'),
                config: {
                  pageAccessToken: longPageToken,
                  pageId: page.id,
                  igAccountId: ig.id,
                  igUsername: ig.username,
                  igName: ig.name,
                  tokenExpiresAt: new Date(Date.now() + 60 * 24 * 60 * 60 * 1000).toISOString(),
                  verifyToken: Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2),
                },
              },
            })
            await setupMetaWebhook(page.id, longPageToken, channel.id, 'instagram')
            created.push(ig.username ? `@${ig.username}` : ig.name)
          } else {
            // Atualiza o token existente e reconfigura webhook
            await prisma.channel.update({
              where: { id: existing.id },
              data: {
                isActive: true,
                // Nome do cartão e @ passam a refletir a conta atual da Meta.
                ...(ig.username || ig.name ? { name: ig.username ? `@${ig.username}` : ig.name } : {}),
                config: {
                  ...(existing.config as any),
                  pageAccessToken: longPageToken,
                  pageId: page.id,
                  igUsername: ig.username,
                  igName: ig.name,
                  tokenExpiresAt: new Date(Date.now() + 60 * 24 * 60 * 60 * 1000).toISOString(),
                },
              },
            })
            await setupMetaWebhook(page.id, longPageToken, existing.id, 'instagram')
            reconnected.push(ig.username ? `@${ig.username}` : ig.name)
          }
        } else if (channelType === 'facebook') {
          const existing = await prisma.channel.findFirst({
            where: { workspaceId, type: 'FACEBOOK', config: { path: ['pageId'], equals: page.id } },
          })
          if (!existing) {
            const channel = await prisma.channel.create({
              data: {
                workspaceId,
                type: 'FACEBOOK',
                name: page.name,
                config: {
                  pageAccessToken: longPageToken,
                  pageId: page.id,
                  tokenExpiresAt: new Date(Date.now() + 60 * 24 * 60 * 60 * 1000).toISOString(),
                  verifyToken: Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2),
                },
              },
            })
            await setupMetaWebhook(page.id, longPageToken, channel.id, 'facebook')
            created.push(page.name)
          } else {
            await prisma.channel.update({
              where: { id: existing.id },
              data: {
                isActive: true,
                // Nome do cartão = nome atual da Página.
                ...(page.name ? { name: page.name } : {}),
                config: {
                  ...(existing.config as any),
                  pageAccessToken: longPageToken,
                  tokenExpiresAt: new Date(Date.now() + 60 * 24 * 60 * 60 * 1000).toISOString(),
                },
              },
            })
            await setupMetaWebhook(page.id, longPageToken, existing.id, 'facebook')
            reconnected.push(page.name)
          }
        }
      }

      const partes: string[] = []
      if (created.length > 0) partes.push(`Novo canal conectado: ${created.join(', ')}`)
      if (reconnected.length > 0) partes.push(`Canal reconectado e reativado: ${reconnected.join(', ')}`)
      const successMsg = partes.length > 0 ? partes.join(' · ') : 'Nenhum canal novo encontrado nesta conta'

      return reply.redirect(`${FRONTEND_URL}/settings?meta_success=${encodeURIComponent(successMsg)}`)
    } catch (err: any) {
      const graphError = err?.response?.data?.error
      console.error(
        '[META-OAUTH] Erro:', graphError?.code, graphError?.error_subcode, '—',
        graphError?.message || err?.message,
        '| raw:', err?.response?.data || err?.message
      )
      const errMsg = graphError?.message || 'Erro ao conectar com Meta'
      return reply.redirect(`${FRONTEND_URL}/settings?meta_error=${encodeURIComponent(errMsg)}`)
    }
  })

  // Renova token de um canal Meta (chamado manualmente ou por cron)
  // POST /integrations/meta/refresh/:channelId
  app.post('/integrations/meta/refresh/:channelId', { onRequest: [app.authenticate] }, async (req, reply) => {
    const { sub } = req.user as { sub: string }
    const { channelId } = req.params as { channelId: string }
    const member = await prisma.workspaceMember.findFirst({ where: { userId: sub } })
    if (!member) return reply.status(403).send({ error: 'Sem permissão' })

    const channel = await prisma.channel.findFirst({
      where: { id: channelId, workspaceId: member.workspaceId },
    })
    if (!channel) return reply.status(404).send({ error: 'Canal não encontrado' })

    const config = channel.config as any

    if (config.authFlow === 'instagram-login') {
      try {
        const res = await axios.get('https://graph.instagram.com/refresh_access_token', {
          params: { grant_type: 'ig_refresh_token', access_token: config.accessToken },
        })
        const newToken = res.data.access_token
        const expiresAt = new Date(Date.now() + 60 * 24 * 60 * 60 * 1000).toISOString()
        await prisma.channel.update({
          where: { id: channelId },
          data: { config: { ...config, accessToken: newToken, tokenExpiresAt: expiresAt } },
        })
        // Reinscreve o webhook com o token renovado (fluxo instagram-login).
        if (config.igAccountId) {
          await setupInstagramLoginWebhook(config.igAccountId, newToken, channelId)
        }
        return reply.send({ ok: true, expiresAt })
      } catch (err: any) {
        console.error('[META-OAUTH][IG-LOGIN] Erro ao renovar token:', err?.response?.data || err?.message)
        return reply.status(400).send({ error: err?.response?.data?.error_message || 'Erro ao renovar token do Instagram' })
      }
    }

    try {
      const res = await axios.get('https://graph.facebook.com/v21.0/oauth/access_token', {
        params: {
          grant_type: 'fb_exchange_token',
          client_id: META_APP_ID,
          client_secret: META_APP_SECRET,
          fb_exchange_token: config.pageAccessToken,
        },
      })
      const newToken = res.data.access_token
      const expiresAt = new Date(Date.now() + 60 * 24 * 60 * 60 * 1000).toISOString()
      await prisma.channel.update({
        where: { id: channelId },
        data: {
          config: {
            ...config,
            pageAccessToken: newToken,
            tokenExpiresAt: expiresAt,
          },
        },
      })
      // Reconfigura o webhook com o novo token
      if (config.pageId) {
        const type = channel.type === 'INSTAGRAM' ? 'instagram' : 'facebook'
        await setupMetaWebhook(config.pageId, newToken, channelId, type)
      }
      return reply.send({ ok: true, expiresAt })
    } catch (err: any) {
      return reply.status(400).send({ error: err?.response?.data?.error?.message || 'Erro ao renovar token' })
    }
  })
}

// Gera um Page Token de longa duração a partir do User Token longo
async function getLongLivedPageToken(shortPageToken: string, longUserToken: string): Promise<string> {
  try {
    // Page tokens gerados a partir de um User Token longo já são de longa duração
    // Buscamos o page token via Graph API usando o User Token longo
    const pageId = await getPageIdFromToken(shortPageToken)
    if (pageId) {
      const res = await axios.get(`https://graph.facebook.com/v21.0/${pageId}`, {
        params: { access_token: longUserToken, fields: 'access_token' },
      })
      if (res.data?.access_token) return res.data.access_token
    }
  } catch (e: any) {
    console.log('[META-OAUTH] getLongLivedPageToken fallback:', e?.response?.data?.error?.message || e?.message)
  }
  return shortPageToken
}

async function getPageIdFromToken(pageToken: string): Promise<string | null> {
  try {
    const res = await axios.get('https://graph.facebook.com/v21.0/me', {
      params: { access_token: pageToken, fields: 'id' },
    })
    return res.data?.id || null
  } catch {
    return null
  }
}

// Configura webhook da página do Facebook para receber mensagens
async function setupMetaWebhook(pageId: string, pageToken: string, channelId: string, type: 'instagram' | 'facebook' = 'facebook') {
  const webhookUrl = `${API_URL}/webhooks/meta/${channelId}`
  const fields = type === 'instagram'
    ? ['messages', 'messaging_postbacks', 'messaging_optins', 'message_deliveries', 'message_reads', 'messaging_referrals']
    : ['messages', 'messaging_postbacks', 'messaging_optins']
  try {
    await axios.post(
      `https://graph.facebook.com/v21.0/${pageId}/subscribed_apps`,
      { subscribed_fields: fields },
      { params: { access_token: pageToken } }
    )
    console.log(`[META-OAUTH] Webhook configurado para página ${pageId} → ${webhookUrl}`)
  } catch (err: any) {
    console.error('[META-OAUTH] Erro ao configurar webhook:', err?.response?.data || err?.message)
  }
}
