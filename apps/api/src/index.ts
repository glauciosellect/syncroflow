import 'dotenv/config'
import Fastify from 'fastify'
import cors from '@fastify/cors'
import helmet from '@fastify/helmet'
import jwt from '@fastify/jwt'
import rateLimit from '@fastify/rate-limit'
import multipart from '@fastify/multipart'
import rawBody from 'fastify-raw-body'
import { redis } from './lib/redis'
import { logger } from './lib/logger'
import { prisma } from './lib/prisma'
import { hashApiKey } from './lib/crypto'

import { authRoutes } from './modules/auth/auth.routes'
import { googleRoutes } from './modules/auth/google.routes'
import { workspaceRoutes } from './modules/workspaces/workspaces.routes'
import { urgencyRoutes } from './modules/urgency/urgency.routes'
import { callsRoutes } from './modules/calls/calls.routes'
import { agendaRoutes } from './modules/calendar/agenda.routes'
import { campaignRoutes } from './modules/campaigns/campaigns.routes'
import { documentsRoutes } from './modules/documents/documents.routes'
import { startCampaignWorker } from './modules/campaigns/campaign.worker'
import { startSyncrolexWorker } from './lib/syncrolex-webhook'
import { startCrmTestadoresSync } from './lib/crm-testadores'
import { agentRoutes } from './modules/agents/agents.routes'
import { trainingRoutes } from './modules/training/training.routes'
import { intentionRoutes } from './modules/intentions/intentions.routes'
import { flowRoutes } from './modules/flows/flows.routes'
import { channelRoutes } from './modules/channels/channels.routes'
import { conversationRoutes } from './modules/conversations/conversations.routes'
import { contactRoutes } from './modules/contacts/contacts.routes'
import { contactListRoutes } from './modules/contacts/contact-lists.routes'
import { knowledgeRoutes } from './modules/knowledge/knowledge.routes'
import { analyticsRoutes } from './modules/analytics/analytics.routes'
import { attendanceRoutes } from './modules/attendances/attendances.routes'
import { billingRoutes } from './modules/billing/billing.routes'
import { stripeRoutes } from './modules/billing/stripe.routes'
import { mcpRoutes } from './modules/mcp/mcp.routes'
import { integrationRoutes } from './modules/integrations/integrations.routes'
import { metaIntegrationRoutes } from './modules/integrations/meta.routes'
import { tiktokRoutes } from './modules/integrations/tiktok.routes'
import { metaWhatsAppSignupRoutes } from './modules/integrations/meta-whatsapp-signup.routes'
import { salvyRoutes } from './modules/integrations/salvy.routes'
import { apiKeyRoutes } from './modules/auth/apikeys.routes'
import { envVariableRoutes } from './modules/auth/env-variables.routes'
import { webhookRoutes } from './modules/webhooks/webhooks.routes'
import { widgetRoutes } from './modules/widget/widget.routes'
import { emailChannelRoutes } from './modules/channels/email/email.routes'
import { comercialRoutes } from './modules/comercial/comercial.routes'
import { ecommerceWebhookRoutes, ecommerceIntegrationRoutes, ecommerceOAuthCallbackRoutes } from './modules/integrations/ecommerce.routes'
import { crmWebhookRoutes, crmOAuthCallbackRoutes, crmRoutes } from './modules/crm/crm.routes'
import { financeWebhookRoutes, financeRoutes } from './modules/finance/finance.routes'
import { marketingWebhookRoutes, marketingOAuthCallbackRoutes, marketingRoutes } from './modules/marketing/marketing.routes'
import { agentToolsRoutes } from './modules/ai/agent-tools.routes'
import { rbacRoutes } from './modules/rbac/rbac.routes'
import { statusRoutes } from './modules/status/status.routes'
import { templateRoutes, seedTemplates } from './modules/templates/templates.routes'
import { publicMessageRoutes } from './modules/public-api/messages.routes'
import { publicAtendimentoRoutes } from './modules/public-api/atendimento.routes'
import { startTrainingWorker } from './modules/ai/training.worker'
import { startMessageWorker } from './modules/webhooks/message.worker'
import { startWelcomeWorker } from './modules/welcome/welcome.worker'
import { startReminderWorker } from './modules/calendar/reminder.worker'
import { startEmailPollingWorker } from './modules/channels/email/email-poll.worker'
import { integrationWorker } from './modules/integrations/integration.worker'
import { initSocket } from './lib/socket'

const app = Fastify({ logger: process.env.NODE_ENV === 'development' })

declare module '@fastify/jwt' {
  interface FastifyJWT {
    user: { sub: string }
  }
}

declare module 'fastify' {
  interface FastifyInstance {
    authenticate: any
    authenticateApiKey: any
  }
}

async function bootstrap() {
  await redis.connect().catch(() => {})

  // Rotas públicas do widget de site aceitam qualquer origem (o domínio é validado
  // contra allowedDomains do canal dentro da própria rota); o resto segue restrito.
  await app.register(cors, (() => (req: { url: string }, cb: (err: Error | null, opts: any) => void) => {
    if (req.url.startsWith('/widget/') || req.url.startsWith('/widget.js')) {
      cb(null, { origin: true, credentials: false })
      return
    }
    cb(null, {
      origin: ['http://localhost:3000', 'http://127.0.0.1:3000', process.env.FRONTEND_URL || ''].filter(Boolean),
      credentials: true,
    })
  }) as any)

  await app.register(helmet, {
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
    hsts: { maxAge: 31536000, includeSubDomains: true },
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    xFrameOptions: { action: 'deny' },
    xContentTypeOptions: true,
  })

  await app.register(jwt, { secret: process.env.JWT_SECRET || 'dev-secret-change-in-prod' })

  // Expõe req.rawBody nas rotas que pedirem (config: { rawBody: true }) — necessário
  // para validar assinaturas HMAC (Stripe, Meta) sobre os bytes exatos recebidos,
  // já que o JSON re-serializado pode não ser idêntico ao original.
  await app.register(rawBody, { field: 'rawBody', global: false, runFirst: true })

  // Limite alinhado ao bucket chat-attachments do Supabase Storage (25MB).
  await app.register(multipart, {
    limits: { fileSize: 26214400, files: 1 },
  })

  // Rate limit global: 200 req/min por IP
  await app.register(rateLimit, {
    global: true,
    max: 200,
    timeWindow: '1 minute',
    redis,
    keyGenerator: (req) => req.ip,
    errorResponseBuilder: () => ({ error: 'Muitas requisições. Tente novamente em instantes.' }),
    allowList: (req: any) => req.url.startsWith('/webhooks/'),
  })

  app.decorate('authenticate', async (req: any, reply: any) => {
    try {
      await req.jwtVerify()
    } catch {
      reply.status(401).send({ error: 'Não autorizado' })
    }
  })

  // Autentica requisições servidor-a-servidor via API Key (sf_...), gerada
  // na tela Integrações → API Keys. Usado por rotas de API pública que
  // sistemas parceiros (ex: GestorAMA) chamam sem sessão de usuário.
  app.decorate('authenticateApiKey', async (req: any, reply: any) => {
    const header = req.headers.authorization
    if (!header?.startsWith('Bearer sf_')) {
      return reply.status(401).send({ error: 'API key ausente ou inválida' })
    }
    const key = header.slice('Bearer '.length)
    const keyHash = hashApiKey(key)
    const apiKey = await prisma.apiKey.findUnique({ where: { keyHash } })
    if (!apiKey) {
      return reply.status(401).send({ error: 'API key inválida' })
    }
    await prisma.apiKey.update({ where: { id: apiKey.id }, data: { lastUsedAt: new Date() } })
    req.workspaceId = apiKey.workspaceId
  })

  app.setErrorHandler((error, req, reply) => {
    logger.error('Request error', { url: req.url, error: error.message, stack: error.stack })
    console.error('[ERRO DETALHADO]', error)
    if (error.name === 'ZodError') {
      return reply.status(400).send({ error: 'Dados inválidos', details: JSON.parse(error.message) })
    }
    if (error.message === 'Email já cadastrado' || error.message.includes('inválid') || error.message.includes('não encontrado')) {
      return reply.status(400).send({ error: error.message })
    }
    reply.status(500).send({ error: process.env.NODE_ENV === 'development' ? error.message : 'Erro interno do servidor' })
  })

  await app.register(authRoutes)
  await app.register(googleRoutes)
  await app.register(workspaceRoutes)
  await app.register(urgencyRoutes)
  await app.register(callsRoutes)
  await app.register(agendaRoutes)
  await app.register(campaignRoutes)
  await app.register(documentsRoutes)
  await app.register(agentRoutes)
  await app.register(trainingRoutes)
  await app.register(intentionRoutes)
  await app.register(flowRoutes)
  await app.register(channelRoutes)
  await app.register(emailChannelRoutes)
  await app.register(conversationRoutes)
  await app.register(contactRoutes)
  await app.register(contactListRoutes)
  await app.register(knowledgeRoutes)
  await app.register(analyticsRoutes)
  await app.register(attendanceRoutes)
  await app.register(billingRoutes)
  await app.register(stripeRoutes)
  await app.register(mcpRoutes)
  await app.register(integrationRoutes)
  await app.register(metaIntegrationRoutes)
  await app.register(tiktokRoutes)
  await app.register(metaWhatsAppSignupRoutes)
  await app.register(salvyRoutes)
  await app.register(apiKeyRoutes)
  await app.register(envVariableRoutes)
  await app.register(webhookRoutes)
  await app.register(widgetRoutes)
  await app.register(comercialRoutes)
  await app.register(ecommerceWebhookRoutes)
  await app.register(ecommerceOAuthCallbackRoutes)
  await app.register(ecommerceIntegrationRoutes)

  // M4 — CRM
  await app.register(crmWebhookRoutes)
  await app.register(crmOAuthCallbackRoutes)
  await app.register(crmRoutes)

  // M5 — Financeiro
  await app.register(financeWebhookRoutes)
  await app.register(financeRoutes)

  // M6 — Marketing
  await app.register(marketingWebhookRoutes)
  await app.register(marketingOAuthCallbackRoutes)
  await app.register(marketingRoutes)

  // M7 — IA Tools
  await app.register(agentToolsRoutes)

  // M8 — RBAC
  await app.register(rbacRoutes)

  // M9 — Status Page
  await app.register(statusRoutes)

  // M10 — Templates
  await app.register(templateRoutes)
  await app.register(publicMessageRoutes)
  await app.register(publicAtendimentoRoutes)

  startTrainingWorker()
  startMessageWorker()
  startWelcomeWorker()
  startReminderWorker()
  startCampaignWorker()
  startSyncrolexWorker()
  startEmailPollingWorker()
  startCrmTestadoresSync()
  integrationWorker

  // Seed de templates iniciais (só roda se o banco estiver vazio)
  await seedTemplates().catch(err => logger.error('Seed templates error', err))

  const port = Number(process.env.PORT) || 3001
  await app.listen({ port, host: '0.0.0.0' })

  const allowedOrigins = [
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    process.env.FRONTEND_URL || '',
  ].filter(Boolean)
  initSocket(app.server, allowedOrigins)

  logger.info(`API rodando na porta ${port}`)
}

bootstrap().catch((err) => {
  logger.error('Falha ao iniciar servidor', err)
  process.exit(1)
})
