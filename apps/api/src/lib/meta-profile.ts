import axios from 'axios'

// Nomes que o sistema coloca quando ainda não sabe quem é a pessoa.
// Só estes podem ser substituídos automaticamente: um nome editado por humano nunca é sobrescrito.
const NOMES_GENERICOS = new Set(['usuário', 'usuario', 'user', 'instagram user', 'instagram'])

export function isNomeGenerico(name?: string | null): boolean {
  const n = (name ?? '').trim().toLowerCase()
  return n === '' || NOMES_GENERICOS.has(n)
}

/** Primeiro nome para a saudação do agente. Devolve '' se só houver @usuário (não é nome). */
export function primeiroNome(name?: string | null): string {
  const n = (name ?? '').trim()
  if (!n || n.startsWith('@') || isNomeGenerico(n)) return ''
  return n.split(/\s+/)[0]
}

/**
 * Busca o nome do remetente de uma DM do Instagram/Facebook com o token do próprio canal.
 * Timeout curto e falha silenciosa: nunca pode travar nem derrubar a resposta ao cliente.
 * Instagram devolve nome e @; Facebook devolve nome. Sem token, sem resposta ou com erro: null.
 */
export async function buscarNomeRemetenteMeta(
  channelType: string,
  cfg: Record<string, any> | null | undefined,
  senderId: string,
): Promise<string | null> {
  try {
    if (!cfg || !senderId) return null
    const igLogin = cfg.authFlow === 'instagram-login'
    const token: string | undefined = igLogin ? cfg.accessToken : cfg.pageAccessToken
    if (!token) return null
    const isFacebook = channelType === 'FACEBOOK'
    const host = igLogin ? 'graph.instagram.com' : 'graph.facebook.com'
    const fields = isFacebook ? 'name' : 'name,username'
    const res = await axios.get(`https://${host}/v21.0/${encodeURIComponent(senderId)}`, {
      params: { fields, access_token: token },
      timeout: 3000,
    })
    const nome = typeof res.data?.name === 'string' ? res.data.name.trim() : ''
    const usuario = typeof res.data?.username === 'string' ? res.data.username.trim() : ''
    if (nome) return nome.slice(0, 120)
    if (usuario) return `@${usuario}`.slice(0, 120)
    return null
  } catch (err: any) {
    // Nunca registra o token nem a URL completa (ela leva o access_token).
    console.log(`[META-PROFILE] perfil de ${channelType} não disponível (${err?.response?.status ?? err?.code ?? 'erro'}) — segue sem nome`)
    return null
  }
}
