import { createWorker } from '../../lib/queue'
import { processAgentResponseComTools } from '../ai/agent-tools'
import { prisma } from '../../lib/prisma'
import { processAgentResponse, detectIntention, detectFlow, processIncomingMedia } from '../ai/ai.service'
import { getWhatsAppProvider } from '../channels/whatsapp/provider.factory'
import { emitNewMessage, emitConversationUpdated } from '../../lib/socket'
import { redis } from '../../lib/redis'
import { scheduleAppointment, listUpcomingAppointments, cancelAppointment, getAgendaContextForPrompt } from '../calendar/calendar.service'
import { generateSpeech } from '../tts/tts.service'
import { getValidGmailToken, sendReply } from '../../lib/gmail'
import { uploadAttachment } from '../../lib/storage'
import { normalizeBrazilianNumber } from '../channels/whatsapp/providers/meta-cloud.provider'
import { detectUrgency, sendUrgencyAlert, shouldSendUrgencyAlert, buildUrgencyReply } from '../urgency/urgency.service'
import { handleDocumentTurn } from '../documents/document-flow'
import { notifySyncrolex } from '../../lib/syncrolex-webhook'
import { fetchComment, replyToComment, shortenForTikTok, type TikTokConfig } from '../../lib/tiktok'
import { buscarNomeRemetenteMeta, isNomeGenerico, primeiroNome } from '../../lib/meta-profile'
import { aiPromisedHandoff } from '../../lib/handoff'
import { moveToWaitingHuman, DEFAULT_HANDOFF_REPLY } from '../urgency/handoff.service'
import axios from 'axios'

const AUDIO_FORCED_KEY = 'audioForced' // modo forçado por #audio/#texto, dentro de contact.variables

// Baixa a mídia recebida (URL temporária/autenticada da Meta) e re-hospeda no
// Supabase Storage, para que o link salvo em Message.mediaUrl não expire nem
// exija o Bearer token da Meta para abrir no navegador do atendente.
// Nunca lança — se falhar, a mensagem segue salva sem mediaUrl permanente.
const EXT_POR_MIME: Record<string, string> = {
  'application/pdf': 'pdf',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/zip': 'zip',
  'text/plain': 'txt',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'video/mp4': 'mp4',
  'audio/ogg': 'ogg',
}

// Documentos de clientes (ex.: escritórios de advocacia) não podem se perder:
// tenta até 3 vezes (a Meta às vezes responde 5xx/timeout na primeira) e só então desiste.
// Nunca lança — se falhar de vez, o chamador marca a mensagem com mediaError.
async function rehostIncomingMedia(
  workspaceId: string,
  mediaUrl: string,
  mimetype: string | undefined,
  authHeader: string | undefined,
  fileName?: string,
): Promise<string | undefined> {
  const MAX_TENTATIVAS = 3
  for (let tentativa = 1; tentativa <= MAX_TENTATIVAS; tentativa++) {
    try {
      const res = await axios.get(mediaUrl, {
        responseType: 'arraybuffer',
        timeout: 45000,
        maxContentLength: 100 * 1024 * 1024,
        headers: authHeader ? { Authorization: authHeader } : undefined,
      })
      const buffer = Buffer.from(res.data)
      const contentTypeHeader = res.headers['content-type']
      const resolvedMimetype = (mimetype || (typeof contentTypeHeader === 'string' ? contentTypeHeader : undefined) || 'application/octet-stream').split(';')[0].trim()
      const extDoNome = fileName?.includes('.') ? fileName.split('.').pop()!.toLowerCase().replace(/[^a-z0-9]/g, '') : ''
      const ext = extDoNome || EXT_POR_MIME[resolvedMimetype] || resolvedMimetype.split('/').pop()?.replace(/[^a-z0-9]/gi, '') || 'bin'
      const { publicUrl } = await uploadAttachment(workspaceId, buffer, resolvedMimetype, `recebido.${ext}`)
      return publicUrl
    } catch (err: any) {
      console.error(`[WORKER] Falha ao re-hospedar mídia recebida (tentativa ${tentativa}/${MAX_TENTATIVAS}):`, err?.message)
      if (tentativa < MAX_TENTATIVAS) await new Promise(r => setTimeout(r, 1500 * tentativa))
    }
  }
  return undefined
}

// Detecta se o remetente é um grupo do WhatsApp (@g.us)
function isWhatsAppGroup(from: string): boolean {
  return from.endsWith('@g.us')
}

// Detecta se a mensagem parece ser de outra IA / bot automatizado
// Evita loop infinito entre agentes
function isBotMessage(text: string): boolean {
  const botPatterns = [
    /obrigad[oa]\s*por\s*(entrar|contatar|nos\s*contatar)/i,
    /atendimento\s*(encerrado|finalizado|conclu[ií]do)/i,
    /foi\s*um\s*prazer\s*(atend|ajud)/i,
    /assistente\s*virtual/i,
    /atendimento\s*autom[aá]tico/i,
    /se\s*precisar.*estamos\s*[àa]\s*disposi/i,
    /qualquer\s*(d[úu]vida|necessidade).*entre\s*em\s*contato/i,
    /conversa\s*(encerrada|finalizada)/i,
  ]
  return botPatterns.some((pattern) => pattern.test(text))
}

// Detecta se a mensagem é uma despedida do cliente
// Quando detectado, o agente responde uma última vez e silencia a conversa por 2h
function isFarewellMessage(text: string): boolean {
  const t = text.trim()
  // "Oi. Boa tarde" / "Olá, bom dia" são saudações, não despedidas — antes caíam aqui
  // e silenciavam a conversa por 2h logo na primeira mensagem do cliente.
  if (/^(oi+|ol[áa]|e\s*a[íi]|opa|hey|hello)\b/i.test(t)) return false
  // Mensagem muito curta com emoji de despedida ou palavras simples
  // (bom dia/boa tarde/boa noite ficam de fora: sem contexto não dá pra separar saudação de despedida)
  const farewellPatterns = [
    /^(tchau|xau|tchauzinho|xauzinho|até\s*mais|até\s*logo|até\s*breve|até\s*amanhã|falou|flw|fui|valeu\s*falou|abraços?|bjs?|bjão|bjoca)[\s!.]*$/i,
    /^(bye|cya|see\s*you|goodbye|hasta\s*luego)[\s!.]*$/i,
    /\b(tchau|xau|até\s*mais|até\s*logo|até\s*breve|até\s*a\s*próxima)\s*[\W]*$/i,
  ]
  // Só aplica em mensagens curtas (≤ 60 chars) para não bloquear respostas longas que mencionem despedida
  return t.length <= 60 && farewellPatterns.some((p) => p.test(t))
}

export function startMessageWorker() {
  return createWorker<{ channelId: string; channelType: string; payload: any }>(
    'messages',
    async (job) => {
      try {
      const { channelId, channelType, payload } = job.data

      const channel = await prisma.channel.findUnique({
        where: { id: channelId },
        include: { agentChannels: { include: { agent: { include: { config: true, intentions: true, flows: { where: { isActive: true } } } } } } },
      })
      if (!channel || !channel.isActive) {
        console.log(`[WORKER] canal inativo ou inexistente — descartado (channelId: ${channelId}, channelType: ${channelType})`)
        return
      }

      const MEDIA_CREDITS = 2
      let from: string, name: string, text: string | undefined
      let incomingMediaType: string | undefined
      let incomingMediaUrl: string | undefined
      let incomingFileName: string | undefined
      let mediaFailed = false // arquivo recebido mas não foi possível guardar
      let emailMetadata: { threadId: string; messageId: string; references?: string; subject: string } | undefined
      let tiktokMeta: { tiktokCommentId: string; tiktokVideoId: string } | undefined
      let suppressReply = false

      if (channelType === 'WHATSAPP') {
        const provider = getWhatsAppProvider()
        const msg = provider.parseWebhook(payload)
        if (!msg) return
        from = msg.from
        name = msg.name
        text = msg.text
        incomingMediaType = msg.mediaType
        incomingFileName = msg.fileName

        // Processar mídia: áudio (transcrição), imagem (visão), documento (extração)
        if (!text && msg.mediaUrl && msg.mediaType) {
          await prisma.workspace.update({
            where: { id: channel.workspaceId },
            data: { credits: { decrement: MEDIA_CREDITS } },
          })

          // Providers com mediaUrl prefixado ("uazapi:", "meta-cloud:", ...) expõem downloadMedia
          // para resolver o id em URL real (e, no caso da Meta, exigem o token de auth no download)
          const providerMediaMatch = msg.mediaUrl.match(/^([a-z-]+):(.+)$/)
          if (providerMediaMatch && provider.downloadMedia) {
            const messageId = providerMediaMatch[2]
            const result = await provider.downloadMedia(messageId, channelId)
            if (result.transcription) {
              text = result.transcription
              if (result.fileURL) {
                incomingMediaUrl = await rehostIncomingMedia(channel.workspaceId, result.fileURL, result.mimetype, result.authHeader, msg.fileName)
                if (!incomingMediaUrl) mediaFailed = true
              }
            } else if (result.fileURL) {
              // Re-hospeda no storage próprio e processa com IA em paralelo — os dois
              // baixam da mesma URL temporária da Meta, rodar em série só aumenta a
              // janela de risco dela expirar entre uma chamada e outra.
              const [rehostedUrl, processedText] = await Promise.all([
                rehostIncomingMedia(channel.workspaceId, result.fileURL, result.mimetype, result.authHeader, msg.fileName),
                processIncomingMedia(result.fileURL, msg.mediaType, result.mimetype, result.authHeader),
              ])
              incomingMediaUrl = rehostedUrl
              if (!rehostedUrl) mediaFailed = true
              text = processedText
            } else {
              // Não conseguiu nem obter o link de download na Meta
              mediaFailed = true
              text = msg.mediaType === 'audio'
                ? '[Áudio recebido — não foi possível transcrever]'
                : msg.mediaType === 'document'
                  ? '[Documento recebido — não foi possível baixar o arquivo]'
                  : '[Mídia recebida]'
            }
          } else {
            const [rehostedUrl, processedText] = await Promise.all([
              rehostIncomingMedia(channel.workspaceId, msg.mediaUrl, undefined, undefined, msg.fileName),
              processIncomingMedia(msg.mediaUrl, msg.mediaType),
            ])
            incomingMediaUrl = rehostedUrl || msg.mediaUrl
            text = processedText
          }

          // Legenda escrita pelo cliente junto do arquivo vem antes do resumo automático
          if (msg.caption && text) text = `${msg.caption}

${text}`
        }

        if (!text) return
        if (isWhatsAppGroup(from)) return
        // Mensagem de bot ou conversa silenciada: a IA NÃO responde, mas a mensagem do
        // cliente precisa chegar no chat — antes era descartada antes de ser gravada,
        // e o atendente nunca via o que o cliente escreveu.
        if (isBotMessage(text)) suppressReply = true

        const silenceKey = `silence:${channelId}:${from}`
        const isSilenced = await redis.get(silenceKey)
        if (isSilenced) { console.log(`[WORKER] conversa silenciada (chave ${silenceKey}) — mensagem gravada, sem resposta`); suppressReply = true }

        // Se cliente se despediu, agenda silêncio de 2h para evitar loop de despedidas
        // O worker continua e processa normalmente — o agente responde a despedida uma última vez
        // Depois disso a conversa fica silenciada até o próximo contato do cliente
        const farewell = !suppressReply && isFarewellMessage(text)
        if (farewell) {
          await redis.set(silenceKey, '1', 'EX', 2 * 60 * 60)
          console.log(`[WORKER] Despedida detectada de ${from} — silenciando por 2h após esta resposta`)
        }

      } else if (channelType === 'TELEGRAM') {
        from = String(payload.message?.from?.id || payload.message?.chat?.id)
        name = payload.message?.from?.first_name || 'Usuário'
        text = payload.message?.text
        if (!text) return
      } else if (channelType === 'LINKEDIN') {
        // LinkedIn Messaging API: payload vem como evento de mensagem direta
        const event = payload?.value ?? payload
        from = event?.sender?.accountUrn || event?.from || String(Math.random())
        name = event?.senderName || 'Usuário LinkedIn'
        text = event?.message?.text || event?.body || event?.content?.text
        if (!text) return

      } else if (channelType === 'META' || channelType === 'INSTAGRAM' || channelType === 'FACEBOOK') {
        console.log('[META] payload raw:', JSON.stringify(payload).slice(0, 800))

        // Instagram Direct: entry[0].messaging[0] (Messenger-style)
        // OU entry[0].changes[0].value com sender/recipient/message direto
        let messaging = payload.entry?.[0]?.messaging?.[0]
        if (!messaging) {
          const val = payload.entry?.[0]?.changes?.[0]?.value
          if (val?.sender && val?.message) {
            messaging = { sender: val.sender, recipient: val.recipient, message: val.message }
          }
        }

        console.log('[META] messaging extraído:', JSON.stringify(messaging))
        if (!messaging) return

        // Ignora echos (mensagens enviadas pelo próprio canal)
        if (messaging.message?.is_echo) {
          console.log('[META] ignorando echo')
          return
        }

        // Ignora eventos sem mensagem de texto (edições, reações, etc)
        if (!messaging.message) return

        from = messaging.sender?.id || String(messaging.sender)
        name = 'Usuário'
        text = messaging.message?.text
        if (!text) return
      } else if (channelType === 'TIKTOK') {
        // payload enxuto do webhook ({ commentId, videoId }) — o autor e o status vêm da API
        const tt = channel.config as unknown as TikTokConfig
        if (tt.needsReconnect) { console.log('[TIKTOK] canal precisa reconectar — descartado'); return }
        const comment = await fetchComment(channelId, tt, payload.videoId, payload.commentId)
        if (!comment || !comment.isPublic || comment.isOwner) return
        from = comment.userId
        name = comment.username
        text = comment.text || payload.text
        if (!text) return
        tiktokMeta = { tiktokCommentId: comment.commentId, tiktokVideoId: comment.videoId }
      } else if (channelType === 'EMAIL') {
        // payload já vem parseado pelo email-poll.worker.ts (GmailMessage)
        from = payload.from
        name = payload.fromName || payload.from
        text = payload.body
        emailMetadata = {
          threadId: payload.threadId,
          messageId: payload.messageId,
          references: payload.references,
          subject: payload.subject,
        }
        if (!text) return
      } else if (channelType === 'WIDGET') {
        // Widget de site: visitorId aleatório gerado no navegador; a resposta é lida por polling
        from = String(payload?.visitorId || '')
        name = String(payload?.name || 'Visitante do site').slice(0, 80)
        text = typeof payload?.text === 'string' ? payload.text.trim().slice(0, 2000) : ''
        if (!from || !text) return
      } else {
        return
      }

      // Dados do arquivo recebido, guardados na mensagem para a tela mostrar nome ou aviso de falha
      const mediaMeta = incomingMediaType ? { fileName: incomingFileName, mediaError: mediaFailed || undefined } : undefined

      const agentChannel = channel.agentChannels[0]
      if (!agentChannel) { console.log('[WORKER] canal sem agente vinculado — descartado'); return }
      // agente padrão do canal (usado ao criar nova conversa)
      const defaultAgent = agentChannel.agent

      const workspace = await prisma.workspace.findUnique({ where: { id: channel.workspaceId } })
      if (!workspace) return

      const isMedia = !!(payload?.message?.mediaUrl || payload?.message?.fileUrl || payload?.message?.url)

      if (workspace.credits <= 0) {
        const noCreditsMsg = '⚠️ O atendimento automático está temporariamente indisponível. Entre em contato conosco para reativar o serviço.'
        if (!suppressReply) {
          if (channelType === 'WHATSAPP') {
            const provider = getWhatsAppProvider()
            await provider.sendText(channelId, from!, noCreditsMsg)
          } else if (channelType === 'TELEGRAM') {
            const botToken = (channel.config as any).botToken
            await axios.post(`https://api.telegram.org/bot${botToken}/sendMessage`, { chat_id: from, text: noCreditsMsg })
          }
        }
        // Sem créditos a IA não responde, mas a mensagem do cliente ainda é gravada no chat
        suppressReply = true
      }

      // Aviso de créditos baixos (≤20% do plano)
      const planCredits: Record<string, number> = { TRIAL: 1000, STARTER: 2000, PRO: 5000, BUSINESS: 15000, ENTERPRISE: 50000 }
      const totalCredits = planCredits[workspace.plan] || 1000
      const lowCreditThreshold = Math.floor(totalCredits * 0.2)
      if (!suppressReply && workspace.credits <= lowCreditThreshold && workspace.credits > 0) {
        const lowMsg = `⚠️ Atenção: você está com apenas ${workspace.credits} créditos restantes. Adquira mais créditos para não interromper seu atendimento.`
        if (channelType === 'WHATSAPP') {
          const provider = getWhatsAppProvider()
          await provider.sendText(channelId, from!, lowMsg)
        }
      }

      let contact = await prisma.contact.findUnique({
        where: { workspaceId_channelId_externalId: { workspaceId: channel.workspaceId, channelId, externalId: from } },
      })
      let isNewContact = !contact

      // Instagram/Facebook: o webhook não traz o nome. Busca o perfil com o token do canal só quando
      // o contato é novo ou ainda está com nome genérico ("Usuário"); nome real ou editado nunca é tocado.
      let nomePerfilMeta: string | null = null
      if ((channelType === 'META' || channelType === 'INSTAGRAM' || channelType === 'FACEBOOK') && (!contact || isNomeGenerico(contact.name))) {
        nomePerfilMeta = await buscarNomeRemetenteMeta(channelType, channel.config as any, from!)
        if (nomePerfilMeta) name = nomePerfilMeta
      }

      // Contato importado manualmente (sem canal ainda) pode já existir com
      // o mesmo telefone — completa esse registro em vez de duplicar.
      if (!contact && channelType === 'WHATSAPP') {
        const normalizedFrom = normalizeBrazilianNumber(from)
        const orphanContact = await prisma.contact.findFirst({
          where: { workspaceId: channel.workspaceId, channelId: null, phone: normalizedFrom },
        })
        if (orphanContact) {
          contact = await prisma.contact.update({
            where: { id: orphanContact.id },
            data: { channelId, externalId: from, name: orphanContact.name || name },
          })
        }
      }

      if (contact && nomePerfilMeta && isNomeGenerico(contact.name)) {
        contact = await prisma.contact.update({ where: { id: contact.id }, data: { name: nomePerfilMeta } })
      }

      if (!contact) {
        contact = await prisma.contact.create({
          data: { workspaceId: channel.workspaceId, channelId, externalId: from, name, phone: channelType === 'WHATSAPP' ? from : undefined },
        })
      }

      let conversation = await prisma.conversation.findFirst({
        where: { channelId, contactId: contact.id, status: { not: 'CLOSED' } },
      })
      if (!conversation) {
        // No widget o contato já nasce no formulário (nome + WhatsApp), antes da 1ª mensagem. Sem este
        // ajuste ele nunca contaria como "contato novo" e não criaria o lead nem a apresentação da IA.
        const hadConversation = channelType === 'WIDGET' && !isNewContact
          ? (await prisma.conversation.count({ where: { contactId: contact.id } })) > 0
          : true
        if (channelType === 'WIDGET' && !hadConversation) isNewContact = true
        conversation = await prisma.conversation.create({
          data: {
            workspaceId: channel.workspaceId,
            agentId: defaultAgent.id,
            channelId,
            contactId: contact.id,
            status: 'AI_ACTIVE',
          },
        })
      }

      // Usa o agente vinculado à conversa (pode ter sido trocado por transferência entre agentes)
      // Se o agente da conversa for diferente do padrão do canal, carrega ele completo
      let agent = defaultAgent
      if (conversation.agentId !== defaultAgent.id) {
        const conversationAgent = await prisma.agent.findUnique({
          where: { id: conversation.agentId },
          include: { config: true, intentions: true, flows: { where: { isActive: true } } },
        })
        if (conversationAgent) agent = conversationAgent as typeof defaultAgent
      }

      // ── Auto-criar Lead ──────────────────────────────────────────────────────
      const config = agent.config
      if (isNewContact && config?.autoCreateLead) {
        try {
          // Resolve stageId: usa o configurado no agente, ou busca a primeira etapa do workspace
          let autoStageId: string | null = null
          const configuredStageId = (config as any).autoLeadStageId
          if (configuredStageId) {
            // Valida que o stage existe e pertence ao workspace
            const stage = await prisma.pipelineStage.findFirst({
              where: { id: configuredStageId, workspaceId: channel.workspaceId },
            })
            autoStageId = stage?.id ?? null
          }
          if (!autoStageId) {
            const firstStage = await prisma.pipelineStage.findFirst({
              where: { workspaceId: channel.workspaceId },
              orderBy: { order: 'asc' },
            })
            autoStageId = firstStage?.id ?? null
          }
          await prisma.lead.create({
            data: {
              workspaceId: channel.workspaceId,
              name: name || from!,
              phone: channelType === 'WHATSAPP' ? from : undefined,
              source: channelType,
              stageId: autoStageId || undefined,
              contactId: contact.id,
              agentId: agent.id,
            },
          })
          console.log(`[WORKER] Lead criado automaticamente: ${name || from} → stage ${autoStageId}`)
          // Avisa o SyncroLex (se o workspace tiver a conexão). Em fila, com nova tentativa se ele estiver fora do ar.
          if (channelType === 'WHATSAPP' && from) {
            notifySyncrolex(channel.workspaceId, 'lead.created', {
              name: name || from,
              phone: from,
              resumo_conversa: `Novo contato pelo WhatsApp. Primeira mensagem: "${(text || '').slice(0, 300)}"`,
            })
          }
        } catch (err: any) {
          console.error('[WORKER] Erro ao criar lead automático:', err?.message)
        }
      }

      // ── Primeiro Atendimento ────────────────────────────────────────────────
      if (!suppressReply && !(contact as any).humanOnly && isNewContact && config?.firstContactEnabled && (config.firstContactText || config.firstContactVideoUrl || config.firstContactFileUrl)) {
        const sentKey = `firstContactSent_${agent.id}`
        const contactVarsCheck = (contact.variables as Record<string, any>) || {}
        if (!contactVarsCheck[sentKey]) {
          const msgs: string[] = []

          if (config.firstContactText) {
            if (channelType === 'WHATSAPP') {
              const provider = getWhatsAppProvider()
              await provider.sendText(channelId, from!, config.firstContactText)
            } else if (channelType === 'TELEGRAM') {
              const botToken = (channel.config as any).botToken
              await axios.post(`https://api.telegram.org/bot${botToken}/sendMessage`, { chat_id: from, text: config.firstContactText })
            }
            msgs.push(config.firstContactText)
          }

          // Enviar vídeo e arquivo em paralelo
          const mediaPromises: Promise<any>[] = []
          if (config.firstContactVideoUrl && channelType === 'WHATSAPP')
            mediaPromises.push(getWhatsAppProvider().sendMedia(channelId, from!, config.firstContactVideoUrl))
          if (config.firstContactFileUrl && channelType === 'WHATSAPP')
            mediaPromises.push(getWhatsAppProvider().sendMedia(channelId, from!, config.firstContactFileUrl, config.firstContactFileName || undefined))
          if (mediaPromises.length) await Promise.all(mediaPromises)

          // Registrar mensagem no histórico
          const fullContent = [config.firstContactText, config.firstContactVideoUrl ? `[Vídeo: ${config.firstContactVideoUrl}]` : null, config.firstContactFileUrl ? `[Arquivo: ${config.firstContactFileName || config.firstContactFileUrl}]` : null].filter(Boolean).join('\n')

          const conv = await prisma.conversation.findFirst({
            where: { channelId, contactId: contact.id, status: { not: 'CLOSED' } },
          }) ?? await prisma.conversation.create({
            data: { workspaceId: channel.workspaceId, agentId: agent.id, channelId, contactId: contact.id, status: 'AI_ACTIVE' },
          })

          const fcMsg = await prisma.message.create({
            data: { conversationId: conv.id, role: 'ASSISTANT', content: fullContent, creditsUsed: 0 },
          })
          try { emitNewMessage(channel.workspaceId, conv.id, fcMsg) } catch {}

          // Marcar como enviado para este agente
          await prisma.contact.update({
            where: { id: contact.id },
            data: { variables: { ...contactVarsCheck, [sentKey]: new Date().toISOString() } },
          })

          // Salvar a mensagem do lead e retornar — IA responderá quando o lead escrever de volta
          const userMsgForFC = await prisma.message.create({
            data: { conversationId: conv.id, role: 'USER', content: text, mediaUrl: incomingMediaUrl, mediaType: incomingMediaType, metadata: mediaMeta as any },
          })
          await prisma.conversation.update({ where: { id: conv.id }, data: { unreadCount: { increment: 1 } } })
          try { emitNewMessage(channel.workspaceId, conv.id, userMsgForFC) } catch {}
          return
        }
      }

      // Carregar histórico e salvar mensagem do usuário em paralelo
      // As 20 mais RECENTES (desc + reverse). Antes era asc + take 20, que pegava as 20
      // mais antigas: em conversas longas a IA ficava sem enxergar o que aconteceu depois.
      const [recentHistoryDesc, userMsg] = await Promise.all([
        prisma.message.findMany({
          where: { conversationId: conversation.id },
          orderBy: { createdAt: 'desc' },
          take: 20,
        }),
        prisma.message.create({
          data: { conversationId: conversation.id, role: 'USER', content: text, mediaUrl: incomingMediaUrl, mediaType: incomingMediaType, metadata: (emailMetadata ?? tiktokMeta ?? mediaMeta) as any },
        }),
      ])
      // userMsg é gravada em paralelo: tira ela do histórico (já vai como userMessage) e põe em ordem cronológica
      const history = recentHistoryDesc.filter((m) => m.id !== userMsg.id).reverse()

      await Promise.all([
        prisma.conversation.update({ where: { id: conversation.id }, data: { unreadCount: { increment: 1 } } }),
        Promise.resolve().then(() => { try { emitNewMessage(channel.workspaceId, conversation.id, userMsg) } catch {} }),
      ])

      if (suppressReply) return

      // Relê o status no banco (não o valor lido no início do worker) para evitar responder
      // quando o operador assumiu a conversa entre a leitura inicial e este ponto (race condition
      // entre o webhook do operador e o processamento desta mensagem do cliente).
      const freshConversation = await prisma.conversation.findUnique({ where: { id: conversation.id }, select: { status: true } })
      if (freshConversation?.status === 'HUMAN_ACTIVE' || freshConversation?.status === 'WAITING_HUMAN') {
        console.log(`[WORKER] Silenciado: conversa ${conversation.id} está em modo humano (${freshConversation.status})`)
        return
      }

      // Contato marcado como "somente humano" — IA nunca responde
      if ((contact as any).humanOnly) {
        console.log(`[WORKER] Silenciado: contato ${contact.id} marcado como humanOnly`)
        await prisma.conversation.update({ where: { id: conversation.id }, data: { status: 'WAITING_HUMAN' } })
        return
      }

      if (config?.maxInteractionsPerChat && conversation.interactionCount >= config.maxInteractionsPerChat) {
        console.log(`[WORKER] Silenciado: conversa ${conversation.id} atingiu limite de ${config.maxInteractionsPerChat} interações (atual: ${conversation.interactionCount})`)
        return
      }

      // ── Descadastro de campanhas ────────────────────────────────────────────
      // Resposta exata PARAR/SAIR/STOP/DESCADASTRAR tira o contato das próximas campanhas.
      if (/^(parar|sair|stop|descadastrar|cancelar\s+inscri[cç][aã]o)[\s.!]*$/i.test(text.trim())) {
        await prisma.contact.update({ where: { id: contact.id }, data: { optedOutAt: new Date() } })
        const optOutReply = 'Pronto, você não receberá mais mensagens de campanha. Se precisar de algo, é só escrever aqui. 🙂'
        try {
          if (channelType === 'WHATSAPP') await getWhatsAppProvider().sendText(channelId, from, optOutReply)
        } catch (err: any) {
          console.error('[WORKER] Falha ao confirmar descadastro:', err?.message)
        }
        const optOutMsg = await prisma.message.create({
          data: { conversationId: conversation.id, role: 'ASSISTANT', content: optOutReply, creditsUsed: 0 },
        })
        try { emitNewMessage(channel.workspaceId, conversation.id, optOutMsg) } catch {}
        return
      }

      // ── Urgência (risco de vida, violência, prisão, saúde grave...) ─────────
      // Vale para qualquer agente, mesmo fora da área de atuação. Avisa um humano de verdade,
      // pausa a IA e só afirma ao cliente que avisou se o alerta realmente saiu.
      if (detectUrgency(text)) {
        const alertResult = (await shouldSendUrgencyAlert(conversation.id))
          ? await sendUrgencyAlert({
              workspaceId: channel.workspaceId,
              conversationId: conversation.id,
              whatsappChannelId: channelType === 'WHATSAPP' ? channelId : undefined,
              clientName: contact.name || from,
              clientPhone: contact.phone || (channelType === 'WHATSAPP' ? from : undefined),
              lastMessage: text,
            })
          : { alerted: true, channelsOk: [] as string[] }
        const urgentReply = buildUrgencyReply(alertResult.alerted)
        const urgentConv = await prisma.conversation.update({
          where: { id: conversation.id },
          data: { status: 'WAITING_HUMAN', transferSummary: `🚨 URGENTE: ${text.slice(0, 300)}` },
        })
        try { emitConversationUpdated(channel.workspaceId, urgentConv) } catch {}
        try {
          if (channelType === 'WHATSAPP') {
            await getWhatsAppProvider().sendText(channelId, from, urgentReply)
          } else if (channelType === 'TELEGRAM') {
            await axios.post(`https://api.telegram.org/bot${(channel.config as any).botToken}/sendMessage`, { chat_id: from, text: urgentReply })
          }
        } catch (err: any) {
          console.error('[WORKER] Falha ao enviar resposta de urgência ao cliente:', err?.message)
        }
        const urgentMsg = await prisma.message.create({
          data: { conversationId: conversation.id, role: 'ASSISTANT', content: urgentReply, creditsUsed: 0 },
        })
        try { emitNewMessage(channel.workspaceId, conversation.id, urgentMsg) } catch {}
        console.log(`[WORKER] URGÊNCIA detectada na conversa ${conversation.id} — alerta enviado: ${alertResult.alerted}`)
        return
      }

      // ── Entrega de documentos (Google Drive) ────────────────────────────────
      // Só atua quando o workspace tem a pasta do Drive configurada. Verifica telefone + contrato,
      // busca apenas dentro da pasta compartilhada e envia o arquivo; se nada for achado, o agente
      // responde normalmente seguindo as próprias orientações (docAiNote).
      let docAiNote = ''
      if (channelType === 'WHATSAPP') {
        const docResult = await handleDocumentTurn({
          workspaceId: channel.workspaceId,
          contact: contact as any,
          conversationId: conversation.id,
          text,
          history: history.map((m) => ({ role: m.role, content: m.content })),
        })
        if (docResult.kind === 'ai') {
          docAiNote = `\n\n[CONTEXTO INTERNO: ${docResult.note}]`
        } else if (docResult.kind !== 'none') {
          const provider = getWhatsAppProvider()
          try {
            if (docResult.kind === 'file') {
              await provider.sendMedia(channelId, from, docResult.fileUrl, docResult.text, docResult.filename)
            } else {
              await provider.sendText(channelId, from, docResult.text)
            }
          } catch (err: any) {
            console.error('[WORKER] Falha ao enviar resposta do fluxo de documentos:', err?.message)
          }
          const docMsg = await prisma.message.create({
            data: {
              conversationId: conversation.id,
              role: 'ASSISTANT',
              content: docResult.text,
              ...(docResult.kind === 'file' ? { mediaUrl: docResult.fileUrl, mediaType: docResult.mediaType } : {}),
              creditsUsed: 0,
            },
          })
          try { emitNewMessage(channel.workspaceId, conversation.id, docMsg) } catch {}
          if (docResult.kind === 'transfer') {
            const conv = await prisma.conversation.update({
              where: { id: conversation.id },
              data: { status: 'WAITING_HUMAN', transferSummary: 'Verificação de contrato para envio de documento não passou' },
            })
            try { emitConversationUpdated(channel.workspaceId, conv) } catch {}
          }
          return
        }
      }

      // ── Formato da resposta (áudio x texto) ─────────────────────────────────
      // Regra: espelha a ÚLTIMA mensagem do cliente. Áudio → áudio. Texto → texto.
      // Exceções, nesta ordem: pedido explícito de "por escrito" na própria mensagem,
      // e o modo forçado pelos comandos #audio / #texto (guardado em chave própria,
      // para o formato de uma conversa anterior nunca "grudar" no cliente).
      const contactVars = (contact.variables as Record<string, any>) || {}
      const forcedMode: 'audio' | 'text' | undefined = contactVars[AUDIO_FORCED_KEY]
      const isAudioMessage = channelType === 'WHATSAPP' && incomingMediaType === 'audio'
      const wantsWritten = /(pors+escrito|escrev[ae]|escrit[oa]|ems+texto|mandas+(ems+)?texto|sems+(os+)?[áa]udio|n[ãa]os+(consigo|posso)s+ouvir)/i.test(text)
      let audioPreference: 'audio' | 'text' = isAudioMessage ? 'audio' : 'text'
      if (forcedMode) audioPreference = forcedMode
      if (wantsWritten) audioPreference = 'text'

      // Comando #texto: usuário pode mudar para respostas em texto
      const lowerText = text.trim().toLowerCase()
      if (lowerText === '#texto') {
        await prisma.contact.update({
          where: { id: contact.id },
          data: { variables: { ...contactVars, [AUDIO_FORCED_KEY]: 'text' } },
        })
        const confirmMsg = 'Perfeito! Responderei sempre em texto. ✍️'
        if (channelType === 'WHATSAPP') {
          const provider = getWhatsAppProvider()
          await provider.sendText(channelId, from, confirmMsg)
        }
        const cfmMsg = await prisma.message.create({
          data: { conversationId: conversation.id, role: 'ASSISTANT', content: confirmMsg, creditsUsed: 0 },
        })
        try { emitNewMessage(channel.workspaceId, conversation.id, cfmMsg) } catch {}
        return
      }

      // Comando #audio: usuário pode voltar para respostas em áudio
      if (lowerText === '#audio' || lowerText === '#áudio') {
        await prisma.contact.update({
          where: { id: contact.id },
          data: { variables: { ...contactVars, [AUDIO_FORCED_KEY]: 'audio' } },
        })
        const confirmMsg = 'Ótimo! Vou responder em áudio. 🎧'
        if (channelType === 'WHATSAPP') {
          const provider = getWhatsAppProvider()
          await provider.sendText(channelId, from, confirmMsg)
        }
        const cfmMsg = await prisma.message.create({
          data: { conversationId: conversation.id, role: 'ASSISTANT', content: confirmMsg, creditsUsed: 0 },
        })
        try { emitNewMessage(channel.workspaceId, conversation.id, cfmMsg) } catch {}
        return
      }
      // ────────────────────────────────────────────────────────────────────────

      // Verificar Google Calendar ANTES das intenções para ter prioridade
      const wsForCalendar = await prisma.workspace.findUnique({
        where: { id: channel.workspaceId },
        select: { googleCalendarEnabled: true } as any,
      }) as any

      const scheduleKeywords = /\bagendar\b|\bagend(e|ar|amento)\b|\bmarcar\b|\breservar\b|\bconsulta\b|\breunião\b|\bhorário\b|\bvaga\b|\bdisponível\b|\bdisponibilidade\b/i
      const cancelKeywords = /\bcancelar\b|\bdesmarcar\b|\bcancelamento\b/i
      const rescheduleKeywords = /\bremarcar\b|\bmudar\s*(o\s*)?(horário|consulta|reunião|data)\b|\btrocar\s*(o\s*)?(horário|consulta|data)\b|\boutro\s*(horário|dia|momento)\b|\bnão\s*posso\s*(nesse|neste)\s*horário\b|\bmudar\s*para\b|\bmudar\s*o\s*dia\b|\btrocar\s*para\b|\bremarcar\s*para\b|\bpode\s*ser\s*(às?|as)\b|\bquero\s*(mudar|trocar|remarcar)\b|\bnão\s*vou\s*poder\b|\bnão\s*consigo\s*(nesse|neste|naquele)\b/i
      const listKeywords = /\bver agenda\b|\bconsultar agenda\b|\bmeus agendamentos\b|\bpróximas consultas\b|\bhorários marcados\b/i
      const hasDateTime = /amanhã|hoje|segunda|terça|quarta|quinta|sexta|sábado|domingo|\d{1,2}[\/\-]\d{1,2}|\d{1,2}\s*h\b|\d{1,2}:\d{2}|próxim|semana|\btarde\b|\bmanhã\b|\bnoite\b|\bde\s*manhã\b|\bà\s*tarde\b/i.test(text)

      let calendarHandled = false
      let responseText: string = ''
      let forceHandoff: string | null = null
      let creditsUsed = 0
      let toolsUsed: string[] = []

      const convHistory = history.map((m) => ({
        role: m.role === 'USER' ? 'user' : 'assistant',
        content: m.content,
      }))

      // Só intercepta com calendar se o contato já tem nome registrado;
      // caso contrário o agente IA precisa coletar dados primeiro
      const contactHasName = !!(contact.name && contact.name.trim().length > 0)
      // Resposta curta a uma pergunta de agenda ("quinta", "a próxima") não repete a palavra "agendar":
      // considera as últimas mensagens da conversa para não deixar o cliente sem agendamento.
      const recentlyScheduling = history.slice(-6).some((m) => scheduleKeywords.test(m.content))

      if (wsForCalendar?.googleCalendarEnabled && contactHasName) {
        if (rescheduleKeywords.test(text) && hasDateTime) {
          // Remarcar = cancelar o existente + agendar novo
          await cancelAppointment({ workspaceId: channel.workspaceId, userMessage: text, contactName: contact.name ?? 'Cliente' })
          const result = await scheduleAppointment({ workspaceId: channel.workspaceId, userMessage: text, contactName: contact.name ?? 'Cliente', contactPhone: channelType === 'WHATSAPP' ? from : undefined, contactId: contact.id, channelId: channel.id, conversationHistory: convHistory })
          responseText = result.success ? `✅ Consulta remarcada!\n${result.message.replace('✅ Consulta agendada com sucesso!\n', '')}` : result.message
          creditsUsed = 1
          calendarHandled = true
        } else if (cancelKeywords.test(text)) {
          const result = await cancelAppointment({ workspaceId: channel.workspaceId, userMessage: text, contactName: contact.name ?? 'Cliente' })
          responseText = result.message
          creditsUsed = 1
          calendarHandled = true
        } else if (listKeywords.test(text)) {
          const result = await listUpcomingAppointments(channel.workspaceId)
          responseText = result.message
          creditsUsed = 1
          calendarHandled = true
        } else if ((scheduleKeywords.test(text) || recentlyScheduling) && hasDateTime) {
          const result = await scheduleAppointment({ workspaceId: channel.workspaceId, userMessage: text, contactName: contact.name ?? 'Cliente', contactPhone: channelType === 'WHATSAPP' ? from : undefined, contactId: contact.id, channelId: channel.id, conversationHistory: convHistory })
          responseText = result.message
          creditsUsed = 1
          calendarHandled = true
        }
      }

      let intention = null
      if (!calendarHandled) {
        try {
          intention = await detectIntention(text, agent.intentions)
        } catch {
          intention = null
        }
      }

      if (calendarHandled) {
        // já processado acima
      } else if (intention && (intention.actionType as string) === 'AGENT_TRANSFER' && (intention as any).transferToAgentId) {
        // Transferência para outro agente especialista
        const targetAgentId = (intention as any).transferToAgentId as string
        const targetAgent = await prisma.agent.findFirst({
          where: { id: targetAgentId, workspaceId: channel.workspaceId },
          include: { config: true, intentions: true, flows: { where: { isActive: true } } },
        })

        if (targetAgent) {
          // Atualiza conversa para usar o novo agente
          await prisma.conversation.update({
            where: { id: conversation.id },
            data: { agentId: targetAgentId },
          })

          // Mensagem de sistema informando a transferência
          const transferMsg = await prisma.message.create({
            data: { conversationId: conversation.id, role: 'SYSTEM', content: `Transferido para o agente: ${targetAgent.name}`, creditsUsed: 0 },
          })
          try { emitNewMessage(channel.workspaceId, conversation.id, transferMsg) } catch {}

          // Processa a resposta com o agente de destino
          const conversationHistory = history.map((m) => ({
            role: (m.role === 'USER' ? 'user' : 'assistant') as 'user' | 'assistant',
            content: m.content,
          }))
          const alreadyIntroduced = history.some(m => m.role === 'ASSISTANT' && m.content.length > 0)
          const transferContext = `\n\n[CONTEXTO INTERNO: Você acaba de assumir esta conversa como especialista de ${targetAgent.name}. ${alreadyIntroduced ? 'O cliente já foi atendido anteriormente. Continue de forma natural sem se reapresentar.' : 'Apresente-se brevemente pelo seu nome.'}]`
          const aiRes = await processAgentResponse({
            agent: targetAgent as any,
            conversationHistory,
            userMessage: text + transferContext,
            agentId: targetAgentId,
            channelType,
          })
          responseText = aiRes.content
          creditsUsed = aiRes.creditsUsed

          console.log(`[WORKER] Transferência de agente: ${agent.name} → ${targetAgent.name} (conv: ${conversation.id})`)
        } else {
          // Agente de destino não encontrado — resposta padrão
          responseText = 'Estou transferindo você para o setor especializado. Por favor, aguarde.'
          creditsUsed = 0
        }

      } else if (intention && (intention.actionType as string) === 'HUMAN_TRANSFER') {
        // Transferir para a equipe: resposta ao cliente + conversa vai para Aguardando humano (feito abaixo)
        responseText = (intention.webhookBody as any)?.fixedMessage || DEFAULT_HANDOFF_REPLY
        creditsUsed = 0
        forceHandoff = `Pediu atendimento humano (${intention.name}): ${text}`

      } else if (intention && intention.actionType === 'INTERNAL') {
        // Intenção interna — mensagem fixa, zero créditos de IA
        responseText = (intention.webhookBody as any)?.fixedMessage || intention.name
        creditsUsed = 0

      } else if (intention && (intention.actionType as string) === 'CALENDAR') {
        // Intenção de calendário — agendar, consultar ou cancelar consulta
        const calendarAction = (intention as any).calendarAction || 'SCHEDULE'

        if (calendarAction === 'LIST') {
          const result = await listUpcomingAppointments(channel.workspaceId)
          responseText = result.message
        } else if (calendarAction === 'CANCEL') {
          const result = await cancelAppointment({
            workspaceId: channel.workspaceId,
            userMessage: text,
            contactName: contact.name ?? 'Cliente',
          })
          responseText = result.message
        } else {
          // SCHEDULE (padrão)
          const result = await scheduleAppointment({
            workspaceId: channel.workspaceId,
            userMessage: text,
            contactName: contact.name ?? 'Cliente',
            contactPhone: channelType === 'WHATSAPP' ? from : undefined,
            contactId: contact.id,
            channelId: channel.id,
            conversationHistory: convHistory,
          })
          responseText = result.message
        }
        creditsUsed = 1

      } else if (intention && intention.webhookUrl) {
        try {
          const webhookRes = await axios({
            method: (intention.webhookMethod || 'POST') as any,
            url: intention.webhookUrl,
            data: intention.webhookBody || {},
            headers: (intention.webhookHeaders as any) || {},
            timeout: 10000,
          })

          if (intention.responseMode === 'API_RAW') {
            responseText = JSON.stringify(webhookRes.data)
          } else if (intention.responseMode === 'FIXED_MESSAGE') {
            responseText = (intention.webhookBody as any)?.fixedMessage || 'Sua solicitação foi processada com sucesso.'
          } else {
            const conversationHistoryForWebhook = history.map((m) => ({
              role: (m.role === 'USER' ? 'user' : 'assistant') as 'user' | 'assistant',
              content: m.content,
            }))
            const aiRes = await processAgentResponse({
              agent: agent as any,
              conversationHistory: conversationHistoryForWebhook,
              userMessage: `O usuário solicitou: "${text}". A API retornou: ${JSON.stringify(webhookRes.data)}. Responda naturalmente ao usuário.`,
              agentId: agent.id,
              channelType,
            })
            responseText = aiRes.content
            creditsUsed = aiRes.creditsUsed
          }

          if (intention.outputVariables && contact) {
            const vars = (intention.outputVariables as any[]) || []
            const contactVars = (contact.variables as Record<string, any>) || {}
            for (const v of vars) {
              if (v.path && webhookRes.data[v.key] !== undefined) {
                contactVars[v.name] = webhookRes.data[v.key]
              }
            }
            await prisma.contact.update({ where: { id: contact.id }, data: { variables: contactVars } })
          }
        } catch {
          responseText = 'Desculpe, não consegui processar sua solicitação no momento.'
        }
      } else {
        // Fluxo padrão — resposta via IA
        const conversationHistory: { role: 'user' | 'assistant'; content: string }[] = history.map((m) => ({
          role: (m.role === 'USER' ? 'user' : 'assistant') as 'user' | 'assistant',
          content: m.content,
        }))

        // Widget do site: a abertura fixa ("Olá! Sou o ...") é exibida só no navegador e nunca é
        // gravada. Sem isto a IA não sabe que já cumprimentou e repete a abertura.
        const widgetWelcome = channelType === 'WIDGET' ? String((channel.config as any)?.welcomeMessage || '').trim() : ''
        if (widgetWelcome && !history.some((m) => m.role === 'ASSISTANT')) {
          conversationHistory.unshift({ role: 'assistant', content: widgetWelcome })
        }
        // "Visitante do site" é só um rótulo do sistema, não o nome real da pessoa.
        const nomeReal = channelType === 'WIDGET' && /^visitante/i.test(contact.name || '') ? '' : (contact.name || '')

        // Detectar fluxo de atendimento ativo para esta mensagem
        const agentFlows = (agent as any).flows || []
        let activeFlow: { id: string; name: string; trigger: string; script: string } | null = null
        if (agentFlows.length > 0) {
          try {
            activeFlow = await detectFlow(text, agentFlows)
          } catch {
            activeFlow = null
          }
        }

        const contactPhone = contact.phone || (channelType === 'WHATSAPP' ? from : null)
        // Verifica se a IA já se apresentou em alguma mensagem anterior do histórico
        const alreadyIntroduced = !!widgetWelcome || history.some(m => m.role === 'ASSISTANT' && m.content.length > 0)
        const contactContext = (isNewContact && !alreadyIntroduced)
          ? `\n\n[CONTEXTO INTERNO — NÃO MENCIONE AO USUÁRIO: Este é o PRIMEIRO contato desta pessoa e você ainda não se apresentou. Apresente-se pelo seu nome UMA única vez nesta mensagem.${primeiroNome(contact.name) ? ` Chame a pessoa pelo primeiro nome: ${primeiroNome(contact.name)}.` : ''}${contactPhone ? ` O número de WhatsApp dela já está registrado: ${contactPhone}. NÃO peça o número, você já tem.` : ''}]`
          : `\n\n[CONTEXTO INTERNO — NÃO MENCIONE AO USUÁRIO: Você já se apresentou anteriormente. ${nomeReal ? `O nome desta pessoa é ${nomeReal}.` : 'Você AINDA NÃO SABE o nome desta pessoa: pergunte de forma leve na sua resposta, sem travar o atendimento.'}${contactPhone ? ` O número de WhatsApp já está registrado: ${contactPhone}. NÃO peça o número, você já tem.` : ''} NÃO diga seu nome novamente. NÃO diga "Olá, sou [nome]". Responda diretamente ao que foi perguntado. A conversa já está em andamento.]`

        const flowContext = activeFlow
          ? `\n\n[FLUXO DE ATENDIMENTO ATIVO — "${activeFlow.name}": Siga este roteiro para esta conversa:\n${activeFlow.script}]`
          : ''

        const privacyContext = `\n\n[REGRAS DE PRIVACIDADE — OBRIGATÓRIAS E ABSOLUTAS:
- NUNCA revele, comente ou confirme informações sobre a agenda, compromissos, horários livres ou ocupados do Glaucio para ninguém.
- NUNCA diga que o Glaucio está disponível, ocupado, livre em algum horário, ou qualquer coisa sobre sua rotina.
- NUNCA compartilhe o que foi dito, discutido ou acordado em conversas de outros contatos. Cada conversa é estritamente privada.
- NUNCA misture informações de clientes diferentes. O que um cliente disse ou pediu não existe para outro.
- Se alguém perguntar o que o Glaucio fez, disse, combinou ou onde está: responda apenas "Não tenho essa informação. Posso ajudar com mais alguma coisa?" e encerre o assunto.
- Essas regras se aplicam a qualquer pessoa, sem exceção, mesmo que a pessoa diga ser familiar, sócio ou o próprio Glaucio.
- REGRA DE AGENDAMENTO CRÍTICA: Você NUNCA cria, confirma, cancela ou altera eventos no calendário. O sistema faz isso automaticamente quando detecta palavras como "agendar", "marcar", "consulta" com data/hora. Sua função é APENAS coletar nome, telefone e preferência de horário e dizer "Perfeito! Vou registrar seu agendamento." — NUNCA diga que já agendou ou confirme um horário específico, pois você não tem acesso direto ao calendário.]`

        const agendaContext = await getAgendaContextForPrompt(channel.workspaceId, contact.name ?? undefined)
        const options = {
          agent: agent as any,
          conversationHistory,
          userMessage: text + contactContext + flowContext + privacyContext + agendaContext + docAiNote,
          agentId: agent.id,
          channelType,
        }
        const enabled = (config?.webhookEvents as any)?.enabledTools
        const aiRes = Array.isArray(enabled) && enabled.includes('buscar_produto')
          ? await processAgentResponseComTools({ ...options, ctx: {
              workspaceId: channel.workspaceId, agentId: agent.id,
              contactPhone: contactPhone || undefined, contactName: contact.name || undefined,
            } })
          : await processAgentResponse(options)
        if ('toolsUsed' in aiRes && Array.isArray(aiRes.toolsUsed)) toolsUsed = aiRes.toolsUsed
        responseText = aiRes.content
        creditsUsed = aiRes.creditsUsed
      }

      if (config?.responseDelay && config.responseDelay > 0) {
        const safeDelay = Math.min(config.responseDelay, 300) // máximo 5 minutos
        await new Promise((r) => setTimeout(r, safeDelay * 1000))
      }

      const aiMsg = await prisma.message.create({
        data: { conversationId: conversation.id, role: 'ASSISTANT', content: responseText, creditsUsed,
          ...(toolsUsed.length ? { metadata: { toolsUsed } } : {}) },
      })
      try { emitNewMessage(channel.workspaceId, conversation.id, aiMsg) } catch {}

      // Se o agente prometeu passar para um humano ("vou transferir", "vou avisar o responsável"...),
      // a conversa vai imediatamente para "Aguardando humano" (e a IA para de responder nela).
      const promisedHandoff = !!forceHandoff || aiPromisedHandoff(responseText)

      const updatedConv = await prisma.conversation.update({
        where: { id: conversation.id },
        data: {
          creditsUsed: { increment: creditsUsed },
          interactionCount: { increment: 1 },
        },
      })
      try { emitConversationUpdated(channel.workspaceId, updatedConv) } catch {}
      if (promisedHandoff) {
        console.log(`[WORKER] Handoff: conversa ${conversation.id} -> WAITING_HUMAN`)
        await moveToWaitingHuman({ workspaceId: channel.workspaceId, conversationId: conversation.id, summary: forceHandoff ?? text })
      }

      await prisma.workspace.update({
        where: { id: channel.workspaceId },
        data: { credits: { decrement: creditsUsed } },
      })


      // A resposta da IA já foi gerada e salva acima — se o envio ao canal externo falhar,
      // não relançamos o erro: isso evitaria que o BullMQ reprocesse o job inteiro (attempts: 3),
      // o que gerava uma NOVA resposta de IA a cada retry (mesma pergunta do usuário respondida
      // várias vezes de formas diferentes) sem nunca corrigir a causa real do erro de envio.
      try {
        if (channelType === 'WHATSAPP') {
          const provider = getWhatsAppProvider()
          if (audioPreference === 'audio') {
            const agentVoice = (config as any)?.ttsVoice || 'onyx'
            const audioBuffer = await generateSpeech(responseText, channel.workspaceId, agentVoice)
            if (audioBuffer && provider.sendAudioBase64) {
              await provider.sendAudioBase64(channelId, from, audioBuffer.toString('base64'))
            } else {
              await provider.sendText(channelId, from, responseText)
            }
          } else {
            const parts = config?.splitLongMessages && responseText.length > 800
              ? responseText.match(/.{1,800}(?:\s|$)/g) || [responseText]
              : [responseText]
            for (const part of parts) {
              await provider.sendText(channelId, from, part.trim())
            }
          }
        } else if (channelType === 'TELEGRAM') {
          const botToken = (channel.config as any).botToken
          await axios.post(`https://api.telegram.org/bot${botToken}/sendMessage`, {
            chat_id: from,
            text: responseText,
          })
        } else if (channelType === 'LINKEDIN') {
          const accessToken = (channel.config as any).accessToken
          if (accessToken && from) {
            await axios.post('https://api.linkedin.com/v2/messages', {
              recipients: [{ 'com.linkedin.voyager.messaging.MessagingMember': { 'com.linkedin.common.UrnId': from } }],
              subject: '',
              body: responseText,
            }, { headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' } })
          }
        } else if (channelType === 'META' || channelType === 'INSTAGRAM' || channelType === 'FACEBOOK') {
          const cfg = channel.config as any
          if (cfg.authFlow === 'instagram-login') {
            // Fluxo novo (Instagram API with Instagram Login) — token e endpoint próprios,
            // não usa pageId/pageAccessToken do Facebook Login clássico.
            console.log('[META-SEND] channelType:', channelType, '| authFlow: instagram-login | igAccountId:', cfg.igAccountId, '| from:', from)
            await axios.post(`https://graph.instagram.com/v21.0/${cfg.igAccountId}/messages`, {
              recipient: { id: from },
              message: { text: responseText },
            }, { params: { access_token: cfg.accessToken } })
          } else {
            const pageToken = cfg.pageAccessToken
            // Instagram (fluxo legado via Facebook Login): envia via /{pageId}/messages
            // Facebook: envia via /{pageId}/messages
            const pageId = cfg.pageId
            console.log('[META-SEND] channelType:', channelType, '| pageId:', pageId, '| from:', from, '| token prefix:', pageToken?.slice(0, 20))
            await axios.post(`https://graph.facebook.com/v21.0/${pageId}/messages`, {
              recipient: { id: from },
              message: { text: responseText },
              messaging_type: 'RESPONSE',
            }, { params: { access_token: pageToken } })
          }
        } else if (channelType === 'TIKTOK' && tiktokMeta) {
          // Resposta pública ao comentário (limite do TikTok: ~150 caracteres)
          const short = shortenForTikTok(responseText)
          await replyToComment(channelId, channel.config as unknown as TikTokConfig, tiktokMeta.tiktokVideoId, tiktokMeta.tiktokCommentId, short)
        } else if (channelType === 'EMAIL' && emailMetadata) {
          const accessToken = await getValidGmailToken(channelId)
          if (accessToken) {
            await sendReply(accessToken, {
              threadId: emailMetadata.threadId,
              messageId: emailMetadata.messageId,
              references: emailMetadata.references,
              to: from,
              subject: emailMetadata.subject.toLowerCase().startsWith('re:') ? emailMetadata.subject : `Re: ${emailMetadata.subject}`,
              body: responseText,
            })
          } else {
            console.error('[EMAIL-SEND] Token inválido para canal', channelId)
          }
        }
      } catch (sendErr: any) {
        // Log alto e claro: a resposta foi gerada mas NÃO chegou ao cliente de verdade.
        console.error(
          `[WORKER] FALHA NO ENVIO (canal ${channelType}, channelId ${channelId}) — mensagem gerada mas não entregue:`,
          sendErr?.response?.data || sendErr?.message
        )
      }

      } catch (err: any) {
        console.error('[WORKER] ERRO:', err?.message || err, '| status:', err?.status ?? err?.response?.status, '| detalhe:', JSON.stringify(err?.error ?? err?.response?.data ?? {}))
        throw err // re-throw para BullMQ registrar como falha e fazer retry
      }
    },
    5
  )
}
