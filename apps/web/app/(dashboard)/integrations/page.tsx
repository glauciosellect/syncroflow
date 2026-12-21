'use client'
import { useState, useEffect } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useSearchParams } from 'next/navigation'
import api from '@/lib/api'
import { useAuthStore } from '@/store/auth.store'
import { Button } from '@/components/ui/button'
import { useToast } from '@/components/ui/use-toast'
import { Loader2, Plug, Unplug, Plus, ChevronRight, CheckCircle, Zap, Key, ExternalLink, Eye, EyeOff } from 'lucide-react'
import { cn } from '@/lib/utils'

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001'

// ─── Catálogos ────────────────────────────────────────────────────────────────

const ECOMMERCE_PLATFORMS = [
  { id: 'nuvemshop',    name: 'Nuvemshop',    description: 'Maior plataforma de e-commerce do Brasil', logo: '🛍️', color: '#00CDBE', auth: 'oauth' },
  { id: 'mercadolivre', name: 'Mercado Livre', description: 'Marketplace líder na América Latina',       logo: '🛒', color: '#FFE600', auth: 'oauth' },
  { id: 'shopify',      name: 'Shopify',       description: 'Plataforma global de e-commerce',           logo: '🏪', color: '#96BF48', auth: 'oauth' },
  { id: 'tiktokshop',   name: 'TikTok Shop',   description: 'Comércio social em crescimento',            logo: '🎵', color: '#FF0050', auth: 'oauth' },
  { id: 'shopee',       name: 'Shopee',         description: 'Marketplace com grande base no Brasil',    logo: '🧡', color: '#EE4D2D', auth: 'oauth' },
  { id: 'catalogo',     name: 'Catálogo da Loja', description: 'Catálogo público consultável por URL e chave de API', logo: '📚', color: '#7C3AED', auth: 'apikey',
    keyLabel: 'Chave da API', keyPlaceholder: 'cole a chave do catálogo', urlLabel: 'URL base da loja', urlPlaceholder: 'https://www.nanahouse.com.br' },
]

const CRM_PLATFORMS = [
  { id: 'hubspot',  name: 'HubSpot',       description: 'CRM completo para vendas e marketing', logo: '🟠', color: '#FF7A59', auth: 'oauth' },
  { id: 'pipedrive',name: 'Pipedrive',     description: 'CRM focado em pipeline de vendas',     logo: '🟢', color: '#00C04B', auth: 'oauth' },
  { id: 'rdcrm',    name: 'RD Station CRM',description: 'CRM brasileiro da RD Station',         logo: '🔵', color: '#0056D2', auth: 'oauth' },
  { id: 'syncrolex',name: 'SyncroLex',     description: 'CRM jurídico — leads e agendamentos automáticos', logo: '⚖️', color: '#1D4ED8', auth: 'webhook',
    urlLabel: 'URL do Webhook', urlPlaceholder: 'https://syncrolex.com.br/api/webhooks/syncroflow',
    keyLabel: 'Token', keyPlaceholder: 'whk_...' },
  { id: 'gestorama', name: 'GestorAMA', description: 'Gestão de doações — contatos do WhatsApp viram apoiadores', logo: '🤝', color: '#F59E0B', auth: 'webhook',
    urlLabel: 'URL do Webhook', urlPlaceholder: 'https://.../integracoes/syncroflow/webhook',
    keyLabel: 'Token', keyPlaceholder: 'token do GestorAMA' },
  { id: 'gestorbim', name: 'GestorBIM', description: 'Gestão de projetos — contatos do WhatsApp viram leads do escritório', logo: '🏗️', color: '#0F766E', auth: 'webhook',
    urlLabel: 'URL do Webhook', urlPlaceholder: 'https://.../syncroflow/webhook/atendimento',
    keyLabel: 'Token do escritório', keyPlaceholder: 'token de assinatura (aparece no GestorBIM)',
    extraLabel: 'ID do escritório', extraPlaceholder: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx' },
]

const FINANCE_PLATFORMS = [
  { id: 'asaas',   name: 'Asaas',    description: 'Cobranças, PIX e boletos automáticos', logo: '💙', color: '#0070F3', auth: 'apikey', keyLabel: 'API Key', keyPlaceholder: '$aact_...' },
  { id: 'pagarme', name: 'Pagar.me', description: 'Gateway de pagamento completo',        logo: '💚', color: '#00A868', auth: 'apikey', keyLabel: 'API Key', keyPlaceholder: 'ak_live_...' },
]

const MARKETING_PLATFORMS = [
  { id: 'rdmarketing',    name: 'RD Station Marketing', description: 'Automação de marketing digital brasileiro', logo: '📣', color: '#0056D2', auth: 'oauth' },
  { id: 'activecampaign', name: 'ActiveCampaign',       description: 'E-mail marketing e automações avançadas',  logo: '⚡', color: '#356AE6', auth: 'apikey', keyLabel: 'API Key', keyPlaceholder: 'sua-api-key', urlLabel: 'URL da conta', urlPlaceholder: 'suaconta.api-us1.com' },
]

const ECOMMERCE_TRIGGERS: Record<string, { value: string; label: string }[]> = {
  nuvemshop:    [{ value: 'orders/created', label: 'Novo pedido criado' }, { value: 'orders/paid', label: 'Pedido pago' }, { value: 'orders/fulfilled', label: 'Pedido enviado' }, { value: 'orders/cancelled', label: 'Pedido cancelado' }, { value: 'customers/created', label: 'Novo cliente' }],
  mercadolivre: [{ value: 'orders_v2', label: 'Nova venda / atualização' }, { value: 'questions', label: 'Comprador fez pergunta' }, { value: 'messages', label: 'Nova mensagem pós-venda' }, { value: 'payments', label: 'Pagamento confirmado' }],
  shopify:      [{ value: 'orders/created', label: 'Novo pedido' }, { value: 'orders/paid', label: 'Pedido pago' }, { value: 'orders/fulfilled', label: 'Pedido enviado' }, { value: 'customers/create', label: 'Novo cliente' }],
  tiktokshop:   [{ value: 'order.created', label: 'Novo pedido criado' }, { value: 'order.status_sync', label: 'Status atualizado' }, { value: 'order.shipping', label: 'Pedido enviado' }, { value: 'order.cancellation', label: 'Pedido cancelado' }],
  shopee:       [{ value: 'order.create_or_update', label: 'Novo pedido / atualização' }, { value: 'order.status_sync', label: 'Status sincronizado' }, { value: 'order.tracking_update', label: 'Rastreamento atualizado' }, { value: 'order.cancel', label: 'Pedido cancelado' }],
}

const TABS = [
  { id: 'ecommerce',   label: 'E-commerce',  icon: '🛍️' },
  { id: 'crm',         label: 'CRM',         icon: '🤝' },
  { id: 'finance',     label: 'Financeiro',  icon: '💰' },
  { id: 'marketing',   label: 'Marketing',   icon: '📣' },
  { id: 'produtividade', label: 'Produtividade', icon: '⚙️' },
]

// ─── Tipos ────────────────────────────────────────────────────────────────────

interface EcommerceIntegration { id: string; platform: string; status: string; shopName: string | null; shopUrl: string | null; createdAt: string; _count: { automations: number } }
interface Automation { id: string; name: string; trigger: string; isActive: boolean; _count: { executions: number } }
interface CrmConnection { id: string; platform: string; status: string; accountName: string | null; createdAt: string; lastDispatch?: { at: string; ok: boolean; error: string | null } | null }
interface FinanceConnection { id: string; platform: string; status: string; accountName: string | null; createdAt: string }
interface MarketingConnection { id: string; platform: string; status: string; accountName: string | null; createdAt: string }

// ─── Componente principal ─────────────────────────────────────────────────────

export default function IntegrationsPage() {
  const { toast } = useToast()
  const queryClient = useQueryClient()
  const [activeTab, setActiveTab] = useState<'ecommerce' | 'crm' | 'finance' | 'marketing' | 'produtividade'>('ecommerce')

  // E-commerce state
  const [selectedIntegration, setSelectedIntegration] = useState<EcommerceIntegration | null>(null)
  const [showNewAutomation, setShowNewAutomation] = useState(false)
  const [newAuto, setNewAuto] = useState({ name: '', trigger: '', message: '', phoneVariable: 'customer_phone' })
  const [shopifyShop, setShopifyShop] = useState('')
  const [shopifyPrompt, setShopifyPrompt] = useState(false)

  // CRM/Finance/Marketing state — apikey forms
  const [apiKeyForm, setApiKeyForm] = useState<Record<string, { key: string; url: string; extra?: string }>>({})

  // ElevenLabs state
  const [elApiKey, setElApiKey] = useState('')
  const [elVoiceId, setElVoiceId] = useState('')
  const [elShowKey, setElShowKey] = useState(false)
  const [elOpen, setElOpen] = useState(false)

  // Auth tokens para Google
  const { token, refreshToken, workspace } = useAuthStore()
  const searchParams = useSearchParams()

  // ─── Queries ────────────────────────────────────────────────────────────────

  const { data: ecommerceIntegrations = [], isLoading: loadingEcommerce } = useQuery<EcommerceIntegration[]>({
    queryKey: ['ecommerce-integrations'],
    queryFn: () => api.get('/ecommerce/integrations').then(r => r.data),
  })

  const { data: automations = [] } = useQuery<Automation[]>({
    queryKey: ['ecommerce-automations', selectedIntegration?.id],
    queryFn: () => api.get(`/ecommerce/integrations/${selectedIntegration!.id}/automations`).then(r => r.data),
    enabled: !!selectedIntegration && selectedIntegration.platform !== 'catalogo',
  })

  const { data: crmConnections = [], isLoading: loadingCrm } = useQuery<CrmConnection[]>({
    queryKey: ['crm-connections'],
    queryFn: () => api.get('/crm/connections').then(r => r.data),
    enabled: activeTab === 'crm',
  })

  const { data: financeConnections = [], isLoading: loadingFinance } = useQuery<FinanceConnection[]>({
    queryKey: ['finance-connections'],
    queryFn: () => api.get('/finance/connections').then(r => r.data),
    enabled: activeTab === 'finance',
  })

  const { data: marketingConnections = [], isLoading: loadingMarketing } = useQuery<MarketingConnection[]>({
    queryKey: ['marketing-connections'],
    queryFn: () => api.get('/marketing/connections').then(r => r.data),
    enabled: activeTab === 'marketing',
  })

  const { data: googleStatus, refetch: refetchGoogle } = useQuery({
    queryKey: ['google-integration'],
    queryFn: () => api.get('/integrations/google').then(r => r.data),
    enabled: activeTab === 'produtividade',
  })

  const { data: elevenStatus, refetch: refetchEleven } = useQuery({
    queryKey: ['elevenlabs-status'],
    queryFn: () => api.get('/integrations/elevenlabs').then(r => r.data).catch(() => ({ connected: false })),
    enabled: activeTab === 'produtividade',
  })

  useEffect(() => {
    const result = searchParams.get('google')
    if (result === 'success') { refetchGoogle(); toast({ title: '✅ Google Calendar conectado!' }) }
    if (result === 'error') toast({ title: 'Erro ao conectar Google Calendar', variant: 'destructive' })
  }, [searchParams])

  // ─── Mutations E-commerce ────────────────────────────────────────────────────

  const connectEcommerceMutation = useMutation({
    mutationFn: (platform: string) =>
      api.get(`/ecommerce/integrations/${platform}/connect${platform === 'shopify' ? `?shop=${shopifyShop}` : ''}`).then(r => r.data),
    onSuccess: (data: { authUrl: string }) => { window.location.href = data.authUrl },
    onError: () => toast({ title: 'Erro ao conectar', variant: 'destructive' }),
  })

  const disconnectEcommerceMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/ecommerce/integrations/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['ecommerce-integrations'] })
      setSelectedIntegration(null)
      toast({ title: 'Integração desconectada' })
    },
  })

  const connectCatalogoMutation = useMutation({
    mutationFn: ({ baseUrl, apiKey }: { baseUrl: string; apiKey: string }) =>
      api.post('/ecommerce/integrations/catalogo', { baseUrl, apiKey, nome: 'Nana House' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['ecommerce-integrations'] })
      setApiKeyForm(p => ({ ...p, catalogo: { key: '', url: '' } }))
      toast({ title: 'Catálogo conectado e testado!' })
    },
    onError: (err: any) => toast({ title: err?.response?.data?.error ?? 'Erro ao conectar catálogo', variant: 'destructive' }),
  })

  const testCatalogoMutation = useMutation({
    mutationFn: () => api.post('/ecommerce/integrations/catalogo/testar').then(r => r.data),
    onSuccess: (data: { ok: boolean; produtos: number; latenciaMs: number }) => {
      toast({ title: `Conexão OK — ${data.produtos} produto(s) em ${data.latenciaMs}ms` })
    },
    onError: (err: any) => toast({ title: err?.response?.data?.error ?? 'Falha no teste', variant: 'destructive' }),
  })

  const createAutomationMutation = useMutation({
    mutationFn: () => api.post(`/ecommerce/integrations/${selectedIntegration!.id}/automations`, {
      name: newAuto.name, trigger: newAuto.trigger,
      actions: [{ type: 'send_whatsapp', phoneVariable: newAuto.phoneVariable, message: newAuto.message }],
    }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['ecommerce-automations', selectedIntegration?.id] })
      queryClient.invalidateQueries({ queryKey: ['ecommerce-integrations'] })
      setShowNewAutomation(false)
      setNewAuto({ name: '', trigger: '', message: '', phoneVariable: 'customer_phone' })
      toast({ title: 'Automação criada!' })
    },
    onError: () => toast({ title: 'Erro ao criar automação', variant: 'destructive' }),
  })

  const toggleAutomationMutation = useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) => api.patch(`/ecommerce/automations/${id}`, { isActive }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['ecommerce-automations', selectedIntegration?.id] }),
  })

  const deleteAutomationMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/ecommerce/automations/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['ecommerce-automations', selectedIntegration?.id] })
      queryClient.invalidateQueries({ queryKey: ['ecommerce-integrations'] })
    },
  })

  // ─── Mutations CRM ───────────────────────────────────────────────────────────

  const connectCrmOAuthMutation = useMutation({
    mutationFn: (platform: string) => api.get(`/crm/${platform}/connect`).then(r => r.data),
    onSuccess: (data: { authUrl: string }) => { window.location.href = data.authUrl },
    onError: () => toast({ title: 'Erro ao conectar CRM', variant: 'destructive' }),
  })

  const connectCrmWebhookMutation = useMutation({
    mutationFn: ({ platform, webhookUrl, webhookToken, escritorioId }: { platform: string; webhookUrl: string; webhookToken: string; escritorioId?: string }) =>
      api.post(`/crm/webhook/${platform}/connect`, { webhookUrl, webhookToken, ...(escritorioId ? { escritorioId } : {}) }).then(() => platform),
    onSuccess: (platform) => {
      queryClient.invalidateQueries({ queryKey: ['crm-connections'] })
      setApiKeyForm(p => ({ ...p, [platform]: { key: '', url: '', extra: '' } }))
      toast({ title: `${platform === 'gestorama' ? 'GestorAMA' : platform === 'gestorbim' ? 'GestorBIM' : 'SyncroLex'} conectado!` })
    },
    onError: (err: any) => toast({ title: err?.response?.data?.error ?? 'Erro ao conectar', variant: 'destructive' }),
  })

  const testSyncrolexMutation = useMutation({
    mutationFn: (platform: string) => api.post(`/crm/webhook/${platform}/test`).then(r => r.data as { ok: boolean; message: string }),
    onSuccess: (r) => {
      queryClient.invalidateQueries({ queryKey: ['crm-connections'] })
      toast({ title: r.ok ? 'Conexão funcionando' : 'Conexão com problema', description: r.message, variant: r.ok ? 'default' : 'destructive' })
    },
    onError: (err: any) => {
      const status = err?.response?.status
      const msg = err?.response?.data?.error || err?.response?.data?.message
      toast({
        title: 'Não foi possível testar',
        description: status === 401 ? 'Sua sessão expirou. Saia e entre de novo no SyncroFlow.' : (msg ? `${msg}${status ? ` (erro ${status})` : ''}` : (status ? `Erro ${status} no servidor.` : 'Sem resposta do servidor. Confira sua internet e tente de novo.')),
        variant: 'destructive',
      })
    },
  })
  const disconnectCrmMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/crm/connections/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['crm-connections'] })
      toast({ title: 'CRM desconectado' })
    },
  })

  // ─── Mutations Finance ───────────────────────────────────────────────────────

  const connectFinanceMutation = useMutation({
    mutationFn: ({ platform, apiKey }: { platform: string; apiKey: string }) =>
      api.post(`/finance/${platform}/connect`, { apiKey }),
    onSuccess: (_, vars) => {
      queryClient.invalidateQueries({ queryKey: ['finance-connections'] })
      setApiKeyForm(p => ({ ...p, [vars.platform]: { key: '', url: '' } }))
      toast({ title: 'Conectado com sucesso!' })
    },
    onError: (err: any) => toast({ title: err?.response?.data?.error ?? 'Erro ao conectar', variant: 'destructive' }),
  })

  const disconnectFinanceMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/finance/connections/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['finance-connections'] })
      toast({ title: 'Desconectado' })
    },
  })

  // ─── Mutations Marketing ─────────────────────────────────────────────────────

  const connectMarketingOAuthMutation = useMutation({
    mutationFn: (platform: string) => api.get(`/marketing/connect/${platform}`).then(r => r.data),
    onSuccess: (data: { authUrl: string }) => { window.location.href = data.authUrl },
    onError: () => toast({ title: 'Erro ao conectar', variant: 'destructive' }),
  })

  const connectMarketingApiKeyMutation = useMutation({
    mutationFn: ({ platform, apiKey, accountUrl }: { platform: string; apiKey: string; accountUrl?: string }) =>
      api.post(`/marketing/${platform}/connect`, { apiKey, accountUrl }),
    onSuccess: (_, vars) => {
      queryClient.invalidateQueries({ queryKey: ['marketing-connections'] })
      setApiKeyForm(p => ({ ...p, [vars.platform]: { key: '', url: '' } }))
      toast({ title: 'Conectado com sucesso!' })
    },
    onError: (err: any) => toast({ title: err?.response?.data?.error ?? 'Erro ao conectar', variant: 'destructive' }),
  })

  const disconnectMarketingMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/marketing/connections/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['marketing-connections'] })
      toast({ title: 'Desconectado' })
    },
  })

  // ─── Mutations Produtividade ─────────────────────────────────────────────────

  const disconnectGoogleMutation = useMutation({
    mutationFn: () => api.delete('/integrations/google'),
    onSuccess: () => { refetchGoogle(); toast({ title: 'Google Calendar desconectado' }) },
  })

  const saveElevenMutation = useMutation({
    mutationFn: () => api.post('/integrations/elevenlabs', { apiKey: elApiKey, voiceId: elVoiceId }),
    onSuccess: () => {
      refetchEleven()
      toast({ title: '✅ ElevenLabs configurado!' })
      setElApiKey(''); setElVoiceId(''); setElOpen(false)
    },
    onError: () => toast({ title: 'Erro ao salvar', variant: 'destructive' }),
  })

  const disconnectElevenMutation = useMutation({
    mutationFn: () => api.delete('/integrations/elevenlabs'),
    onSuccess: () => { refetchEleven(); toast({ title: 'ElevenLabs desconectado' }) },
  })

  // ─── Helpers ─────────────────────────────────────────────────────────────────

  const ecommerceMap = new Map(ecommerceIntegrations.map(i => [i.platform, i]))
  const crmMap = new Map(crmConnections.map(c => [c.platform, c]))
  const financeMap = new Map(financeConnections.map(c => [c.platform, c]))
  const marketingMap = new Map(marketingConnections.map(c => [c.platform, c]))
  const triggerOptions = selectedIntegration ? (ECOMMERCE_TRIGGERS[selectedIntegration.platform] ?? []) : []

  const getFormVal = (platform: string, field: 'key' | 'url' | 'extra') => apiKeyForm[platform]?.[field] ?? ''
  const setFormVal = (platform: string, field: 'key' | 'url' | 'extra', value: string) =>
    setApiKeyForm(p => ({ ...p, [platform]: { ...p[platform], [field]: value } }))

  // ─── Render ──────────────────────────────────────────────────────────────────

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Integrações</h1>
        <p className="text-sm text-muted-foreground mt-1">
          Conecte suas plataformas de e-commerce, CRM, financeiro e marketing para automatizar tudo.
        </p>
      </div>

      {/* Abas */}
      <div className="flex gap-1 p-1 bg-muted rounded-xl w-fit">
        {TABS.map(tab => (
          <button
            key={tab.id}
            onClick={() => { setActiveTab(tab.id as any); setSelectedIntegration(null) }}
            className={cn(
              'flex items-center gap-1.5 px-4 py-2 text-sm font-medium rounded-lg transition-all',
              activeTab === tab.id ? 'bg-background shadow text-foreground' : 'text-muted-foreground hover:text-foreground'
            )}
          >
            <span>{tab.icon}</span> {tab.label}
          </button>
        ))}
      </div>

      {/* ── ABA E-COMMERCE ─────────────────────────────────────────────────────── */}
      {activeTab === 'ecommerce' && (
        <>
          {/* Detalhe integração selecionada */}
          {selectedIntegration && (
            <div className="bg-card border rounded-2xl p-6 space-y-5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <span className="text-3xl">{ECOMMERCE_PLATFORMS.find(p => p.id === selectedIntegration.platform)?.logo}</span>
                  <div>
                    <h2 className="font-bold text-lg capitalize">{selectedIntegration.platform}</h2>
                    {selectedIntegration.shopName && <p className="text-sm text-muted-foreground">{selectedIntegration.shopName}</p>}
                  </div>
                  <span className="flex items-center gap-1 text-xs text-green-600 bg-green-50 px-2 py-0.5 rounded-full font-medium">
                    <CheckCircle className="w-3 h-3" /> Conectado
                  </span>
                </div>
                <div className="flex gap-2">
                  {selectedIntegration.platform === 'catalogo' ? (
                    <Button variant="outline" size="sm" onClick={() => testCatalogoMutation.mutate()}
                      disabled={testCatalogoMutation.isPending}>
                      {testCatalogoMutation.isPending ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <Plug className="w-4 h-4 mr-1" />}
                      Testar conexão
                    </Button>
                  ) : (
                    <Button variant="outline" size="sm" onClick={() => setShowNewAutomation(true)}>
                      <Plus className="w-4 h-4 mr-1" /> Nova Automação
                    </Button>
                  )}
                  <Button variant="outline" size="sm" className="text-red-600 hover:text-red-700 hover:bg-red-50"
                    onClick={() => disconnectEcommerceMutation.mutate(selectedIntegration.id)}
                    disabled={disconnectEcommerceMutation.isPending}>
                    <Unplug className="w-4 h-4 mr-1" /> Desconectar
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => setSelectedIntegration(null)}>Voltar</Button>
                </div>
              </div>

              {showNewAutomation && selectedIntegration.platform !== 'catalogo' && (
                <div className="border rounded-xl p-4 space-y-4 bg-muted/30">
                  <h3 className="font-semibold text-sm">Nova Automação</h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-xs font-medium">Nome</label>
                      <input className="w-full px-3 py-2 text-sm border rounded-lg bg-background"
                        placeholder="Ex: Pedido confirmado → WhatsApp"
                        value={newAuto.name} onChange={e => setNewAuto(p => ({ ...p, name: e.target.value }))} />
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-medium">Quando isso acontecer</label>
                      <select className="w-full px-3 py-2 text-sm border rounded-lg bg-background"
                        value={newAuto.trigger} onChange={e => setNewAuto(p => ({ ...p, trigger: e.target.value }))}>
                        <option value="">Selecione o evento</option>
                        {triggerOptions.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
                      </select>
                    </div>
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium">Mensagem WhatsApp</label>
                    <textarea className="w-full px-3 py-2 text-sm border rounded-lg bg-background resize-none" rows={3}
                      placeholder="Olá {customer.name}! Seu pedido #{order.number} foi confirmado."
                      value={newAuto.message} onChange={e => setNewAuto(p => ({ ...p, message: e.target.value }))} />
                    <p className="text-xs text-muted-foreground">Variáveis: {'{customer.name}'}, {'{order.number}'}, {'{order.total}'}, {'{order.status}'}</p>
                  </div>
                  <div className="flex gap-2">
                    <Button size="sm" onClick={() => createAutomationMutation.mutate()}
                      disabled={!newAuto.name || !newAuto.trigger || !newAuto.message || createAutomationMutation.isPending}>
                      {createAutomationMutation.isPending ? <Loader2 className="w-3 h-3 animate-spin mr-1" /> : <Zap className="w-3 h-3 mr-1" />}
                      Criar automação
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => setShowNewAutomation(false)}>Cancelar</Button>
                  </div>
                </div>
              )}

              {selectedIntegration.platform !== 'catalogo' && (
              <div className="space-y-2">
                <h3 className="font-semibold text-sm">Automações ({automations.length})</h3>
                {automations.length === 0 ? (
                  <div className="text-center py-8 text-sm text-muted-foreground border border-dashed rounded-xl">
                    Nenhuma automação ainda. Crie a primeira acima.
                  </div>
                ) : automations.map(auto => (
                  <div key={auto.id} className="flex items-center justify-between p-3 border rounded-xl bg-background">
                    <div className="flex items-center gap-3">
                      <Zap className={cn('w-4 h-4', auto.isActive ? 'text-green-500' : 'text-gray-400')} />
                      <div>
                        <p className="text-sm font-medium">{auto.name}</p>
                        <p className="text-xs text-muted-foreground">
                          {triggerOptions.find(t => t.value === auto.trigger)?.label ?? auto.trigger} · {auto._count.executions} execuções
                        </p>
                      </div>
                    </div>
                    <div className="flex gap-1.5">
                      <Button variant="ghost" size="sm" className="text-xs h-7 px-2"
                        onClick={() => toggleAutomationMutation.mutate({ id: auto.id, isActive: !auto.isActive })}>
                        {auto.isActive ? 'Pausar' : 'Ativar'}
                      </Button>
                      <Button variant="ghost" size="sm" className="text-xs h-7 px-2 text-red-500 hover:text-red-600 hover:bg-red-50"
                        onClick={() => deleteAutomationMutation.mutate(auto.id)}>
                        Remover
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
              )}
              {selectedIntegration.platform === 'catalogo' && (
                <p className="text-sm text-muted-foreground">
                  Use a tool <strong>buscar_produto</strong> no agente para consultar produtos, preços e links deste catálogo. A chave fica criptografada e nunca é exibida aqui.
                </p>
              )}
            </div>
          )}

          {/* Catálogo e-commerce */}
          {!selectedIntegration && (
            <>
              {ecommerceIntegrations.length > 0 && (
                <div className="space-y-3">
                  <h2 className="font-semibold text-sm text-muted-foreground uppercase tracking-wider">Conectadas</h2>
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                    {ecommerceIntegrations.map(integration => {
                      const platform = ECOMMERCE_PLATFORMS.find(p => p.id === integration.platform)
                      return (
                        <button key={integration.id} onClick={() => setSelectedIntegration(integration)}
                          className="text-left p-4 border rounded-xl bg-card hover:shadow-md transition-all group">
                          <div className="flex items-center justify-between mb-2">
                            <div className="flex items-center gap-2">
                              <span className="text-2xl">{platform?.logo ?? '🔌'}</span>
                              <div>
                                <p className="font-semibold text-sm capitalize">{integration.platform}</p>
                                {integration.shopName && <p className="text-xs text-muted-foreground truncate max-w-[140px]">{integration.shopName}</p>}
                              </div>
                            </div>
                            <ChevronRight className="w-4 h-4 text-muted-foreground group-hover:text-foreground" />
                          </div>
                          <div className="flex items-center justify-between text-xs">
                            <span className="flex items-center gap-1 text-green-600"><CheckCircle className="w-3 h-3" /> Ativo</span>
                            <span className="text-muted-foreground">{integration._count.automations} automações</span>
                          </div>
                        </button>
                      )
                    })}
                  </div>
                </div>
              )}

              <div className="space-y-3">
                <h2 className="font-semibold text-sm text-muted-foreground uppercase tracking-wider">Disponíveis</h2>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                  {ECOMMERCE_PLATFORMS.map(platform => {
                    if (ecommerceMap.has(platform.id)) return null
                    return (
                      <div key={platform.id} className="p-4 border rounded-xl bg-card space-y-3">
                        <div className="flex items-center gap-2">
                          <span className="text-2xl">{platform.logo}</span>
                          <div>
                            <p className="font-semibold text-sm">{platform.name}</p>
                            <p className="text-xs text-muted-foreground">{platform.description}</p>
                          </div>
                        </div>
                        {platform.auth === 'apikey' ? (
                          <div className="space-y-2">
                            <div className="flex items-center gap-1.5">
                              <Key className="w-3 h-3 text-muted-foreground" />
                              <label className="text-xs font-medium">{(platform as any).urlLabel}</label>
                            </div>
                            <input className="w-full px-3 py-2 text-sm border rounded-lg bg-background"
                              placeholder={(platform as any).urlPlaceholder} value={getFormVal(platform.id, 'url')}
                              onChange={e => setFormVal(platform.id, 'url', e.target.value)} />
                            <div className="flex items-center gap-1.5">
                              <Key className="w-3 h-3 text-muted-foreground" />
                              <label className="text-xs font-medium">{(platform as any).keyLabel}</label>
                            </div>
                            <input type="password" className="w-full px-3 py-2 text-sm border rounded-lg bg-background font-mono"
                              placeholder={(platform as any).keyPlaceholder} value={getFormVal(platform.id, 'key')}
                              onChange={e => setFormVal(platform.id, 'key', e.target.value)} />
                            <Button size="sm" className="w-full text-xs"
                              disabled={!getFormVal(platform.id, 'url') || !getFormVal(platform.id, 'key') || connectCatalogoMutation.isPending}
                              onClick={() => connectCatalogoMutation.mutate({
                                baseUrl: getFormVal(platform.id, 'url'),
                                apiKey: getFormVal(platform.id, 'key'),
                              })}>
                              {connectCatalogoMutation.isPending ? <Loader2 className="w-3 h-3 animate-spin mr-1" /> : <Plug className="w-3 h-3 mr-1" />}
                              Testar e conectar
                            </Button>
                          </div>
                        ) : platform.id === 'shopify' && shopifyPrompt ? (
                          <div className="space-y-2">
                            <input className="w-full px-3 py-2 text-sm border rounded-lg bg-background"
                              placeholder="minha-loja.myshopify.com" value={shopifyShop}
                              onChange={e => setShopifyShop(e.target.value)} />
                            <div className="flex gap-2">
                              <Button size="sm" className="flex-1 text-xs" onClick={() => connectEcommerceMutation.mutate('shopify')}
                                disabled={!shopifyShop || connectEcommerceMutation.isPending}>
                                {connectEcommerceMutation.isPending ? <Loader2 className="w-3 h-3 animate-spin" /> : 'Conectar'}
                              </Button>
                              <Button variant="outline" size="sm" className="text-xs" onClick={() => setShopifyPrompt(false)}>Cancelar</Button>
                            </div>
                          </div>
                        ) : (
                          <Button size="sm" className="w-full text-xs" disabled={connectEcommerceMutation.isPending}
                            onClick={() => platform.id === 'shopify' ? setShopifyPrompt(true) : connectEcommerceMutation.mutate(platform.id)}>
                            {connectEcommerceMutation.isPending ? <Loader2 className="w-3 h-3 animate-spin mr-1" /> : <Plug className="w-3 h-3 mr-1" />}
                            Conectar
                          </Button>
                        )}
                      </div>
                    )
                  })}
                </div>
              </div>
            </>
          )}
        </>
      )}

      {/* ── ABA CRM ────────────────────────────────────────────────────────────── */}
      {activeTab === 'crm' && (
        <div className="space-y-6">
          {loadingCrm ? (
            <div className="flex justify-center py-12"><Loader2 className="w-6 h-6 animate-spin text-muted-foreground" /></div>
          ) : (
            <>
              {crmConnections.length > 0 && (
                <div className="space-y-3">
                  <h2 className="font-semibold text-sm text-muted-foreground uppercase tracking-wider">Conectados</h2>
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                    {crmConnections.map(conn => {
                      const platform = CRM_PLATFORMS.find(p => p.id === conn.platform)
                      return (
                        <div key={conn.id} className="p-4 border rounded-xl bg-card space-y-3">
                          <div className="flex items-center justify-between">
                            <div className="flex items-center gap-2">
                              <span className="text-2xl">{platform?.logo}</span>
                              <div>
                                <p className="font-semibold text-sm">{platform?.name}</p>
                                {conn.accountName && <p className="text-xs text-muted-foreground">{conn.accountName}</p>}
                              </div>
                            </div>
                            <span className="flex items-center gap-1 text-xs text-green-600 bg-green-50 px-2 py-0.5 rounded-full font-medium">
                              <CheckCircle className="w-3 h-3" /> Ativo
                            </span>
                          </div>
                          {(conn.platform === 'syncrolex' || conn.platform === 'gestorama' || conn.platform === 'gestorbim') && (
                            <div className="space-y-2">
                              <p className={cn('text-xs', conn.lastDispatch ? (conn.lastDispatch.ok ? 'text-green-700' : 'text-red-600') : 'text-muted-foreground')}>
                                {conn.lastDispatch
                                  ? (conn.lastDispatch.ok
                                    ? `Último envio com sucesso em ${new Date(conn.lastDispatch.at).toLocaleString('pt-BR')}`
                                    : `Último envio falhou em ${new Date(conn.lastDispatch.at).toLocaleString('pt-BR')}: ${conn.lastDispatch.error ?? 'erro'}`)
                                  : 'Nenhum envio ainda. Clique em Testar conexão.'}
                              </p>
                              <Button variant="outline" size="sm" className="w-full text-xs" onClick={() => testSyncrolexMutation.mutate(conn.platform)} disabled={testSyncrolexMutation.isPending}>
                                {testSyncrolexMutation.isPending ? <Loader2 className="w-3 h-3 mr-1 animate-spin" /> : <Zap className="w-3 h-3 mr-1" />} Testar conexão
                              </Button>
                            </div>
                          )}
                          <Button variant="outline" size="sm" className="w-full text-xs text-red-600 hover:text-red-700 hover:bg-red-50"
                            onClick={() => disconnectCrmMutation.mutate(conn.id)}
                            disabled={disconnectCrmMutation.isPending}>
                            <Unplug className="w-3 h-3 mr-1" /> Desconectar
                          </Button>
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}

              <div className="space-y-3">
                <h2 className="font-semibold text-sm text-muted-foreground uppercase tracking-wider">Disponíveis</h2>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                  {CRM_PLATFORMS.map(platform => {
                    if (crmMap.has(platform.id)) return null

                    if (platform.auth === 'webhook') {
                      const urlVal = getFormVal(platform.id, 'url')
                      const keyVal = getFormVal(platform.id, 'key')
                      const extraVal = getFormVal(platform.id, 'extra')
                      return (
                        <div key={platform.id} className="p-4 border rounded-xl bg-card space-y-3">
                          <div className="flex items-center gap-2">
                            <span className="text-2xl">{platform.logo}</span>
                            <div>
                              <p className="font-semibold text-sm">{platform.name}</p>
                              <p className="text-xs text-muted-foreground">{platform.description}</p>
                            </div>
                          </div>
                          <div className="space-y-2">
                            <div className="flex items-center gap-1.5">
                              <Zap className="w-3 h-3 text-muted-foreground" />
                              <label className="text-xs font-medium">{platform.urlLabel}</label>
                            </div>
                            <input className="w-full px-3 py-2 text-sm border rounded-lg bg-background font-mono"
                              placeholder={platform.urlPlaceholder} value={urlVal}
                              onChange={e => setFormVal(platform.id, 'url', e.target.value)} />
                            <div className="flex items-center gap-1.5">
                              <Key className="w-3 h-3 text-muted-foreground" />
                              <label className="text-xs font-medium">{platform.keyLabel}</label>
                            </div>
                            <input className="w-full px-3 py-2 text-sm border rounded-lg bg-background font-mono"
                              placeholder={platform.keyPlaceholder} value={keyVal}
                              onChange={e => setFormVal(platform.id, 'key', e.target.value)} />
                            {'extraLabel' in platform && (
                              <>
                                <div className="flex items-center gap-1.5">
                                  <Key className="w-3 h-3 text-muted-foreground" />
                                  <label className="text-xs font-medium">{(platform as any).extraLabel}</label>
                                </div>
                                <input className="w-full px-3 py-2 text-sm border rounded-lg bg-background font-mono"
                                  placeholder={(platform as any).extraPlaceholder} value={extraVal}
                                  onChange={e => setFormVal(platform.id, 'extra', e.target.value)} />
                              </>
                            )}
                            <Button size="sm" className="w-full text-xs"
                              disabled={!urlVal || !keyVal || ('extraLabel' in platform && !extraVal) || connectCrmWebhookMutation.isPending}
                              onClick={() => connectCrmWebhookMutation.mutate({ platform: platform.id, webhookUrl: urlVal, webhookToken: keyVal, escritorioId: extraVal || undefined })}>
                              {connectCrmWebhookMutation.isPending ? <Loader2 className="w-3 h-3 animate-spin mr-1" /> : <Plug className="w-3 h-3 mr-1" />}
                              Conectar
                            </Button>
                          </div>
                        </div>
                      )
                    }

                    return (
                      <div key={platform.id} className="p-4 border rounded-xl bg-card space-y-3">
                        <div className="flex items-center gap-2">
                          <span className="text-2xl">{platform.logo}</span>
                          <div>
                            <p className="font-semibold text-sm">{platform.name}</p>
                            <p className="text-xs text-muted-foreground">{platform.description}</p>
                          </div>
                        </div>
                        <Button size="sm" className="w-full text-xs"
                          onClick={() => connectCrmOAuthMutation.mutate(platform.id)}
                          disabled={connectCrmOAuthMutation.isPending}>
                          {connectCrmOAuthMutation.isPending ? <Loader2 className="w-3 h-3 animate-spin mr-1" /> : <ExternalLink className="w-3 h-3 mr-1" />}
                          Conectar via OAuth
                        </Button>
                      </div>
                    )
                  })}
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* ── ABA FINANCEIRO ──────────────────────────────────────────────────────── */}
      {activeTab === 'finance' && (
        <div className="space-y-6">
          {loadingFinance ? (
            <div className="flex justify-center py-12"><Loader2 className="w-6 h-6 animate-spin text-muted-foreground" /></div>
          ) : (
            <>
              {financeConnections.length > 0 && (
                <div className="space-y-3">
                  <h2 className="font-semibold text-sm text-muted-foreground uppercase tracking-wider">Conectados</h2>
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                    {financeConnections.map(conn => {
                      const platform = FINANCE_PLATFORMS.find(p => p.id === conn.platform)
                      return (
                        <div key={conn.id} className="p-4 border rounded-xl bg-card space-y-3">
                          <div className="flex items-center justify-between">
                            <div className="flex items-center gap-2">
                              <span className="text-2xl">{platform?.logo}</span>
                              <div>
                                <p className="font-semibold text-sm">{platform?.name}</p>
                                {conn.accountName && <p className="text-xs text-muted-foreground">{conn.accountName}</p>}
                              </div>
                            </div>
                            <span className="flex items-center gap-1 text-xs text-green-600 bg-green-50 px-2 py-0.5 rounded-full font-medium">
                              <CheckCircle className="w-3 h-3" /> Ativo
                            </span>
                          </div>
                          <Button variant="outline" size="sm" className="w-full text-xs text-red-600 hover:text-red-700 hover:bg-red-50"
                            onClick={() => disconnectFinanceMutation.mutate(conn.id)}
                            disabled={disconnectFinanceMutation.isPending}>
                            <Unplug className="w-3 h-3 mr-1" /> Desconectar
                          </Button>
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}

              <div className="space-y-3">
                <h2 className="font-semibold text-sm text-muted-foreground uppercase tracking-wider">Disponíveis</h2>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                  {FINANCE_PLATFORMS.map(platform => {
                    if (financeMap.has(platform.id)) return null
                    const keyVal = getFormVal(platform.id, 'key')
                    return (
                      <div key={platform.id} className="p-4 border rounded-xl bg-card space-y-3">
                        <div className="flex items-center gap-2">
                          <span className="text-2xl">{platform.logo}</span>
                          <div>
                            <p className="font-semibold text-sm">{platform.name}</p>
                            <p className="text-xs text-muted-foreground">{platform.description}</p>
                          </div>
                        </div>
                        <div className="space-y-2">
                          <div className="flex items-center gap-1.5">
                            <Key className="w-3 h-3 text-muted-foreground" />
                            <label className="text-xs font-medium">{platform.keyLabel}</label>
                          </div>
                          <input className="w-full px-3 py-2 text-sm border rounded-lg bg-background font-mono"
                            placeholder={platform.keyPlaceholder} value={keyVal}
                            onChange={e => setFormVal(platform.id, 'key', e.target.value)} />
                          <Button size="sm" className="w-full text-xs"
                            disabled={!keyVal || connectFinanceMutation.isPending}
                            onClick={() => connectFinanceMutation.mutate({ platform: platform.id, apiKey: keyVal })}>
                            {connectFinanceMutation.isPending ? <Loader2 className="w-3 h-3 animate-spin mr-1" /> : <Plug className="w-3 h-3 mr-1" />}
                            Conectar
                          </Button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* ── ABA MARKETING ──────────────────────────────────────────────────────── */}
      {activeTab === 'marketing' && (
        <div className="space-y-6">
          {loadingMarketing ? (
            <div className="flex justify-center py-12"><Loader2 className="w-6 h-6 animate-spin text-muted-foreground" /></div>
          ) : (
            <>
              {marketingConnections.length > 0 && (
                <div className="space-y-3">
                  <h2 className="font-semibold text-sm text-muted-foreground uppercase tracking-wider">Conectados</h2>
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                    {marketingConnections.map(conn => {
                      const platform = MARKETING_PLATFORMS.find(p => p.id === conn.platform)
                      return (
                        <div key={conn.id} className="p-4 border rounded-xl bg-card space-y-3">
                          <div className="flex items-center justify-between">
                            <div className="flex items-center gap-2">
                              <span className="text-2xl">{platform?.logo}</span>
                              <div>
                                <p className="font-semibold text-sm">{platform?.name}</p>
                                {conn.accountName && <p className="text-xs text-muted-foreground">{conn.accountName}</p>}
                              </div>
                            </div>
                            <span className="flex items-center gap-1 text-xs text-green-600 bg-green-50 px-2 py-0.5 rounded-full font-medium">
                              <CheckCircle className="w-3 h-3" /> Ativo
                            </span>
                          </div>
                          <Button variant="outline" size="sm" className="w-full text-xs text-red-600 hover:text-red-700 hover:bg-red-50"
                            onClick={() => disconnectMarketingMutation.mutate(conn.id)}
                            disabled={disconnectMarketingMutation.isPending}>
                            <Unplug className="w-3 h-3 mr-1" /> Desconectar
                          </Button>
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}

              <div className="space-y-3">
                <h2 className="font-semibold text-sm text-muted-foreground uppercase tracking-wider">Disponíveis</h2>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                  {MARKETING_PLATFORMS.map(platform => {
                    if (marketingMap.has(platform.id)) return null
                    const keyVal = getFormVal(platform.id, 'key')
                    const urlVal = getFormVal(platform.id, 'url')
                    return (
                      <div key={platform.id} className="p-4 border rounded-xl bg-card space-y-3">
                        <div className="flex items-center gap-2">
                          <span className="text-2xl">{platform.logo}</span>
                          <div>
                            <p className="font-semibold text-sm">{platform.name}</p>
                            <p className="text-xs text-muted-foreground">{platform.description}</p>
                          </div>
                        </div>
                        {platform.auth === 'oauth' ? (
                          <Button size="sm" className="w-full text-xs"
                            onClick={() => connectMarketingOAuthMutation.mutate(platform.id)}
                            disabled={connectMarketingOAuthMutation.isPending}>
                            {connectMarketingOAuthMutation.isPending ? <Loader2 className="w-3 h-3 animate-spin mr-1" /> : <ExternalLink className="w-3 h-3 mr-1" />}
                            Conectar via OAuth
                          </Button>
                        ) : (
                          <div className="space-y-2">
                            <div className="flex items-center gap-1.5">
                              <Key className="w-3 h-3 text-muted-foreground" />
                              <label className="text-xs font-medium">{(platform as any).keyLabel}</label>
                            </div>
                            <input className="w-full px-3 py-2 text-sm border rounded-lg bg-background font-mono"
                              placeholder={(platform as any).keyPlaceholder} value={keyVal}
                              onChange={e => setFormVal(platform.id, 'key', e.target.value)} />
                            {(platform as any).urlLabel && (
                              <>
                                <label className="text-xs font-medium">{(platform as any).urlLabel}</label>
                                <input className="w-full px-3 py-2 text-sm border rounded-lg bg-background font-mono"
                                  placeholder={(platform as any).urlPlaceholder} value={urlVal}
                                  onChange={e => setFormVal(platform.id, 'url', e.target.value)} />
                              </>
                            )}
                            <Button size="sm" className="w-full text-xs"
                              disabled={!keyVal || connectMarketingApiKeyMutation.isPending}
                              onClick={() => connectMarketingApiKeyMutation.mutate({ platform: platform.id, apiKey: keyVal, accountUrl: urlVal || undefined })}>
                              {connectMarketingApiKeyMutation.isPending ? <Loader2 className="w-3 h-3 animate-spin mr-1" /> : <Plug className="w-3 h-3 mr-1" />}
                              Conectar
                            </Button>
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* ── ABA PRODUTIVIDADE ───────────────────────────────────────────────────── */}
      {activeTab === 'produtividade' && (
        <div className="space-y-4 max-w-2xl">

          {/* Google Calendar */}
          <div className={cn('p-5 border rounded-2xl bg-card space-y-3', googleStatus?.connected ? 'border-green-200' : '')}>
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-xl bg-white border flex items-center justify-center shrink-0 shadow-sm">
                  <svg viewBox="0 0 24 24" className="w-6 h-6">
                    <path d="M19 3h-1V1h-2v2H8V1H6v2H5C3.9 3 3 3.9 3 5v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm0 16H5V8h14v11zM7 10h5v5H7z" fill="#4285F4"/>
                  </svg>
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <p className="font-semibold text-sm">Google Calendar</p>
                    {googleStatus?.connected ? (
                      <span className="flex items-center gap-1 text-xs text-green-600 bg-green-50 px-2 py-0.5 rounded-full font-medium">
                        <CheckCircle className="w-3 h-3" /> Conectado
                      </span>
                    ) : (
                      <span className="text-xs text-muted-foreground bg-muted px-2 py-0.5 rounded-full">Não conectado</span>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {googleStatus?.connected
                      ? `Conta: ${googleStatus.email}${googleStatus.tokenExpired ? ' · ⚠️ Token expirado' : ''}`
                      : 'Agentes criam agendamentos automaticamente no seu calendário'}
                  </p>
                </div>
              </div>
              <div className="flex gap-2 shrink-0">
                {googleStatus?.connected ? (
                  <>
                    {googleStatus.tokenExpired && (
                      <Button size="sm" className="text-xs bg-[#4285F4] hover:bg-[#3367D6] text-white"
                        onClick={() => { window.location.href = `${API_URL}/integrations/google/connect?token=${refreshToken || token}&wid=${workspace?.id || ''}` }}>
                        Reconectar
                      </Button>
                    )}
                    <Button size="sm" variant="outline" className="text-xs text-red-600 hover:bg-red-50 border-red-200"
                      onClick={() => disconnectGoogleMutation.mutate()} disabled={disconnectGoogleMutation.isPending}>
                      {disconnectGoogleMutation.isPending ? <Loader2 className="w-3 h-3 animate-spin" /> : <Unplug className="w-3 h-3 mr-1" />}
                      Desconectar
                    </Button>
                  </>
                ) : (
                  <Button size="sm" className="text-xs bg-[#4285F4] hover:bg-[#3367D6] text-white"
                    onClick={() => { window.location.href = `${API_URL}/integrations/google/connect?token=${refreshToken || token}&wid=${workspace?.id || ''}` }}>
                    <ExternalLink className="w-3 h-3 mr-1" /> Conectar
                  </Button>
                )}
              </div>
            </div>
            {googleStatus?.connected && (
              <p className="text-xs text-muted-foreground border-t pt-3">
                Agentes com intenção de agendamento criarão eventos automaticamente neste calendário durante as conversas.
              </p>
            )}
          </div>

          {/* ElevenLabs */}
          <div className={cn('p-5 border rounded-2xl bg-card space-y-3', elevenStatus?.connected ? 'border-green-200' : '')}>
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-xl bg-muted border flex items-center justify-center text-2xl shrink-0">🎙️</div>
                <div>
                  <div className="flex items-center gap-2">
                    <p className="font-semibold text-sm">ElevenLabs</p>
                    {elevenStatus?.connected ? (
                      <span className="flex items-center gap-1 text-xs text-green-600 bg-green-50 px-2 py-0.5 rounded-full font-medium">
                        <CheckCircle className="w-3 h-3" /> Conectado
                      </span>
                    ) : (
                      <span className="text-xs text-muted-foreground bg-muted px-2 py-0.5 rounded-full">Não configurado</span>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {elevenStatus?.connected
                      ? `Voice ID: ${elevenStatus.voiceId || '—'} · Respostas em áudio humanizado`
                      : 'Ative respostas em áudio com voz humanizada no WhatsApp'}
                  </p>
                </div>
              </div>
              <div className="flex gap-2 shrink-0">
                {elevenStatus?.connected ? (
                  <>
                    <Button size="sm" variant="outline" className="text-xs" onClick={() => setElOpen(o => !o)}>Reconfigurar</Button>
                    <Button size="sm" variant="outline" className="text-xs text-red-600 hover:bg-red-50 border-red-200"
                      onClick={() => disconnectElevenMutation.mutate()} disabled={disconnectElevenMutation.isPending}>
                      {disconnectElevenMutation.isPending ? <Loader2 className="w-3 h-3 animate-spin" /> : <Unplug className="w-3 h-3 mr-1" />}
                      Desconectar
                    </Button>
                  </>
                ) : (
                  <Button size="sm" className="text-xs" onClick={() => setElOpen(o => !o)}>
                    <Key className="w-3 h-3 mr-1" /> Configurar
                  </Button>
                )}
              </div>
            </div>

            {elOpen && (
              <div className="border-t pt-4 space-y-3">
                <div className="space-y-1">
                  <label className="text-xs font-medium">API Key do ElevenLabs</label>
                  <div className="relative">
                    <input type={elShowKey ? 'text' : 'password'} value={elApiKey}
                      onChange={e => setElApiKey(e.target.value)} placeholder="sk_..."
                      className="w-full px-3 py-2 text-sm border rounded-lg bg-background font-mono pr-10" />
                    <button type="button" onClick={() => setElShowKey(v => !v)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground">
                      {elShowKey ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                  <p className="text-xs text-muted-foreground">elevenlabs.io → Profile → API Key</p>
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium">Voice ID</label>
                  <input value={elVoiceId} onChange={e => setElVoiceId(e.target.value)}
                    placeholder="Ex: pNInz6obpgDQGcFmaJgB"
                    className="w-full px-3 py-2 text-sm border rounded-lg bg-background font-mono" />
                  <p className="text-xs text-muted-foreground">elevenlabs.io → Voice Library → copie o ID</p>
                </div>
                <div className="flex gap-2">
                  <Button size="sm" className="text-xs"
                    disabled={!elApiKey.trim() || !elVoiceId.trim() || saveElevenMutation.isPending}
                    onClick={() => saveElevenMutation.mutate()}>
                    {saveElevenMutation.isPending ? <Loader2 className="w-3 h-3 animate-spin mr-1" /> : null}
                    Salvar
                  </Button>
                  <Button size="sm" variant="ghost" className="text-xs" onClick={() => setElOpen(false)}>Cancelar</Button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
