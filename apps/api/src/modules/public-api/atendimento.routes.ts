import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { prisma } from '../../lib/prisma'

// API pública SOMENTE LEITURA do atendimento, para o Águia (sistema parceiro da NuSystem).
// Autenticada por API Key (Bearer sf_...): a chave já pertence a UM workspace e toda consulta
// é filtrada por ele. Trava extra, fechada por padrão: só responde se o workspace da chave
// estiver em ATENDIMENTO_API_WORKSPACES (ids separados por vírgula). Sem a variável, tudo
// devolve 403 e nenhum dado sai. Só GET; nada aqui grava, apaga ou envia mensagem.
// Não devolve telefone nem e-mail do contato.
function workspacePermitido(workspaceId: string): boolean {
  const lista = (process.env.ATENDIMENTO_API_WORKSPACES || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  return lista.includes(workspaceId)
}

export async function publicAtendimentoRoutes(app: FastifyInstance) {
  app.addHook('onRequest', app.authenticateApiKey)
  app.addHook('onRequest', async (req, reply) => {
    const workspaceId = (req as any).workspaceId as string | undefined
    if (!workspaceId || !workspacePermitido(workspaceId)) {
      return reply.status(403).send({ error: 'API de atendimento não liberada para este workspace' })
    }
  })

  // Conversas recentes (mais novas primeiro). since = ISO; cursor = id da última conversa recebida.
  app.get('/api/atendimento/conversas', async (req, reply) => {
    const workspaceId = (req as any).workspaceId as string
    const q = z.object({
      since: z.string().datetime().optional(),
      limit: z.coerce.number().int().min(1).max(100).default(50),
      cursor: z.string().optional(),
    }).parse(req.query)

    const rows = await prisma.conversation.findMany({
      where: { workspaceId, ...(q.since ? { startedAt: { gte: new Date(q.since) } } : {}) },
      orderBy: { startedAt: 'desc' },
      take: q.limit + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      select: {
        id: true, protocol: true, status: true, startedAt: true, endedAt: true,
        interactionCount: true, creditsUsed: true,
        channel: { select: { type: true, name: true } },
        contact: { select: { name: true } },
      },
    })
    const temMais = rows.length > q.limit
    const itens = temMais ? rows.slice(0, q.limit) : rows
    return reply.send({ itens, proximoCursor: temMais ? itens[itens.length - 1].id : null })
  })

  // Mensagens de uma conversa do workspace da chave (mais antigas primeiro).
  app.get('/api/atendimento/conversas/:id/mensagens', async (req, reply) => {
    const workspaceId = (req as any).workspaceId as string
    const { id } = req.params as { id: string }
    const q = z.object({ limit: z.coerce.number().int().min(1).max(200).default(100) }).parse(req.query)

    const conversa = await prisma.conversation.findFirst({ where: { id, workspaceId }, select: { id: true } })
    if (!conversa) return reply.status(404).send({ error: 'Conversa não encontrada' })

    const mensagens = await prisma.message.findMany({
      where: { conversationId: conversa.id, deletedAt: null },
      orderBy: { createdAt: 'asc' },
      take: q.limit,
      select: { id: true, role: true, content: true, createdAt: true },
    })
    return reply.send({ mensagens })
  })

  // Resumo dos últimos N dias: conversas por status e por canal, e leads novos.
  app.get('/api/atendimento/resumo', async (req, reply) => {
    const workspaceId = (req as any).workspaceId as string
    const { dias } = z.object({ dias: z.coerce.number().int().min(1).max(90).default(7) }).parse(req.query)
    const desde = new Date(Date.now() - dias * 86_400_000)

    const [porStatus, conversas, leads] = await Promise.all([
      prisma.conversation.groupBy({ by: ['status'], where: { workspaceId, startedAt: { gte: desde } }, _count: { _all: true } }),
      prisma.conversation.findMany({ where: { workspaceId, startedAt: { gte: desde } }, select: { channel: { select: { type: true } } } }),
      prisma.lead.count({ where: { workspaceId, createdAt: { gte: desde } } }),
    ])
    const porCanal: Record<string, number> = {}
    for (const c of conversas) porCanal[c.channel.type] = (porCanal[c.channel.type] || 0) + 1
    return reply.send({
      dias,
      conversas: conversas.length,
      porStatus: Object.fromEntries(porStatus.map((s) => [s.status, s._count._all])),
      porCanal,
      leads,
    })
  })
}
