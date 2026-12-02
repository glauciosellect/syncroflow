'use client'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useState, useEffect, useMemo, useRef, useCallback, Suspense } from 'react'
import { useSearchParams } from 'next/navigation'
import api from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import {
  Search, MessageSquare, UserCheck, Bot, Send, Loader2,
  X, RotateCcw, ChevronRight, ChevronLeft, Tag, StickyNote, Variable,
  Phone, Mail, Clock, Hash, Plus, Check, Pencil, FileText, Trash2, AlertTriangle, Download,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatDateTime, channelLabel } from '@/lib/utils'
import { useSocketConnect, useSocketEvent } from '@/hooks/use-socket'
import { ChannelIcon } from '@/components/channel-icon'
import { MessageComposer } from '@/components/shared/message-composer'
import { TemplateSelector } from '@/components/shared/template-selector'
import { NewConversationDialog } from '@/components/shared/new-conversation-dialog'
import { useAuthStore } from '@/store/auth.store'
import { AddToListButton, ListFilterBar, ManageListsDialog, listsByContact, useContactLists } from '@/components/chat/contact-lists'

// Toca um beep suave ao chegar mensagem nova
function playNotificationSound() {
  try {
    const ctx = new (window.AudioContext || (window as any).webkitAudioContext)()
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.frequency.setValueAtTime(880, ctx.currentTime)
    osc.frequency.exponentialRampToValueAtTime(440, ctx.currentTime + 0.15)
    gain.gain.setValueAtTime(0.3, ctx.currentTime)
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.3)
    osc.start(ctx.currentTime)
    osc.stop(ctx.currentTime + 0.3)
  } catch {}
}

// Separador de dia no histórico do chat ("Hoje" / "Ontem" / "21/09/2026") —
// sem isso, mensagens de dias diferentes ficavam ambíguas mostrando só HH:mm.
function formatDayLabel(date: string | Date) {
  const d = new Date(date)
  const today = new Date()
  const yesterday = new Date(today); yesterday.setDate(today.getDate() - 1)
  const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString()
  if (sameDay(d, today)) return 'Hoje'
  if (sameDay(d, yesterday)) return 'Ontem'
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' })
}

const statusColors: Record<string, string> = {
  AI_ACTIVE: 'bg-blue-100 text-blue-700',
  WAITING_HUMAN: 'bg-yellow-100 text-yellow-700',
  HUMAN_ACTIVE: 'bg-green-100 text-green-700',
  CLOSED: 'bg-gray-100 text-gray-500',
}
// Plataforma/site de origem: nome do canal (ex.: "NuSystem Idiomas") + domínio gravado pelo widget, quando houver
function origemLabel(conv: any): string {
  const base = channelLabel(conv?.channel?.type)
  const nome = conv?.channel?.name
  const site = (conv?.contact?.variables as any)?.site
  const partes = [base]
  if (nome && nome !== base) partes.push(nome)
  else if (site) partes.push(site)
  return partes.join(' · ')
}

const statusLabels: Record<string, string> = {
  AI_ACTIVE: 'IA Ativa', WAITING_HUMAN: 'Em Espera', HUMAN_ACTIVE: 'Humano', CLOSED: 'Encerrada',
}

// ─── Coluna 3: Painel de Perfil do Contato ────────────────────────────────────
function ContactPanel({ contactId, workspaceId }: { contactId: string; workspaceId?: string }) {
  const qc = useQueryClient()
  const [editingNote, setEditingNote] = useState(false)
  const [noteText, setNoteText] = useState('')
  const [newTag, setNewTag] = useState('')
  const [addingTag, setAddingTag] = useState(false)
  const [activeSection, setActiveSection] = useState<'info' | 'vars' | 'history'>('info')

  const { data: contact } = useQuery({
    queryKey: ['contact', contactId],
    queryFn: () => api.get(`/contacts/${contactId}`).then(r => r.data),
    enabled: !!contactId,
  })

  const { data: history } = useQuery({
    queryKey: ['contact-history', contactId],
    queryFn: () => api.get(`/contacts/${contactId}/conversations`).then(r => r.data),
    enabled: !!contactId && activeSection === 'history',
  })

  const [noteError, setNoteError] = useState<string | null>(null)

  const updateMutation = useMutation({
    mutationFn: (data: any) => api.patch(`/contacts/${contactId}`, data).then(r => r.data),
    onSuccess: (saved) => {
      // Grava na tela exatamente o que o servidor confirmou, sem esperar o refetch:
      // antes a nota "sumia" por instantes (ou para sempre se o refetch falhasse).
      if (saved?.id) qc.setQueryData(['contact', contactId], saved)
      qc.invalidateQueries({ queryKey: ['contact', contactId] })
    },
  })

  // Só fecha o editor depois que o servidor confirmou. Se falhar, o texto digitado
  // continua na tela com aviso — nunca se perde uma anotação em silêncio.
  const handleSaveNote = async () => {
    setNoteError(null)
    try {
      await updateMutation.mutateAsync({ notes: noteText })
      setEditingNote(false)
    } catch (e: any) {
      setNoteError(e?.response?.data?.error || 'Não foi possível salvar a nota. Seu texto foi mantido — tente novamente.')
    }
  }

  const handleAddTag = () => {
    if (!newTag.trim() || !contact) return
    const tags = [...(contact.tags || []), newTag.trim()]
    updateMutation.mutate({ tags })
    setNewTag('')
    setAddingTag(false)
  }

  const handleRemoveTag = (tag: string) => {
    if (!contact) return
    updateMutation.mutate({ tags: contact.tags.filter((t: string) => t !== tag) })
  }

  if (!contact) return (
    <div className="w-72 border-l border-gray-100 flex items-center justify-center">
      <Loader2 className="w-5 h-5 animate-spin text-gray-300" />
    </div>
  )

  const vars = contact.variables ? Object.entries(contact.variables as Record<string, any>) : []

  return (
    <div className="w-72 border-l border-gray-100 flex flex-col shrink-0 bg-white">
      {/* Avatar + nome */}
      <div className="p-4 border-b border-gray-100 text-center">
        <div className="w-14 h-14 rounded-full bg-gradient-to-br from-[#1565C0] to-[#2E7D32] flex items-center justify-center text-white text-xl font-bold mx-auto mb-2">
          {(contact.name || contact.phone || '?')[0].toUpperCase()}
        </div>
        <div className="font-semibold text-gray-900 text-sm">{contact.name || 'Sem nome'}</div>
        {contact.phone && (
          <div className="flex items-center justify-center gap-1 mt-0.5 text-xs text-gray-400">
            <Phone className="w-3 h-3" />{contact.phone}
          </div>
        )}
        {contact.email && (
          <div className="flex items-center justify-center gap-1 mt-0.5 text-xs text-gray-400">
            <Mail className="w-3 h-3" />{contact.email}
          </div>
        )}
      </div>

      {/* Tabs internas */}
      <div className="flex border-b border-gray-100">
        {[
          { key: 'info', label: 'Info' },
          { key: 'vars', label: 'Variáveis' },
          { key: 'history', label: 'Histórico' },
        ].map(t => (
          <button
            key={t.key}
            onClick={() => setActiveSection(t.key as any)}
            className={cn(
              'flex-1 py-2 text-xs font-medium transition-colors',
              activeSection === t.key
                ? 'text-[#1565C0] border-b-2 border-[#1565C0]'
                : 'text-gray-400 hover:text-gray-600'
            )}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-4">

        {/* ABA: INFO */}
        {activeSection === 'info' && (
          <>
            {/* Somente Humano */}
            <div className={`flex items-center justify-between rounded-lg px-3 py-2 border transition-colors ${contact.humanOnly ? 'bg-orange-50 border-orange-200' : 'bg-gray-50 border-gray-200'}`}>
              <div>
                <p className="text-xs font-semibold text-gray-700">Somente atendimento humano</p>
                <p className="text-xs text-gray-400">IA não responde este contato</p>
              </div>
              <button
                onClick={() => updateMutation.mutate({ humanOnly: !contact.humanOnly })}
                className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors focus:outline-none ${contact.humanOnly ? 'bg-orange-500' : 'bg-gray-300'}`}
              >
                <span className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${contact.humanOnly ? 'translate-x-[18px]' : 'translate-x-1'}`} />
              </button>
            </div>

            {/* Tags */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-semibold text-gray-500 uppercase tracking-wide flex items-center gap-1">
                  <Tag className="w-3 h-3" /> Tags
                </span>
                <button
                  onClick={() => setAddingTag(true)}
                  className="text-xs text-[#1565C0] hover:underline flex items-center gap-0.5"
                >
                  <Plus className="w-3 h-3" /> Adicionar
                </button>
              </div>

              {addingTag && (
                <div className="flex gap-1 mb-2">
                  <Input
                    className="h-6 text-xs"
                    placeholder="Nova tag..."
                    value={newTag}
                    onChange={e => setNewTag(e.target.value)}
                    onKeyDown={e => e.key === 'Enter' && handleAddTag()}
                    autoFocus
                  />
                  <button onClick={handleAddTag} className="text-green-600 hover:text-green-700">
                    <Check className="w-4 h-4" />
                  </button>
                  <button onClick={() => { setAddingTag(false); setNewTag('') }} className="text-gray-400 hover:text-gray-600">
                    <X className="w-4 h-4" />
                  </button>
                </div>
              )}

              {contact.tags?.length > 0 ? (
                <div className="flex flex-wrap gap-1">
                  {contact.tags.map((tag: string) => (
                    <span
                      key={tag}
                      className="inline-flex items-center gap-1 text-xs bg-blue-50 text-blue-700 rounded-full px-2 py-0.5"
                    >
                      {tag}
                      <button onClick={() => handleRemoveTag(tag)} className="hover:text-red-500">
                        <X className="w-2.5 h-2.5" />
                      </button>
                    </span>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-gray-300 italic">Sem tags</p>
              )}
            </div>

            {/* Notas */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-semibold text-gray-500 uppercase tracking-wide flex items-center gap-1">
                  <StickyNote className="w-3 h-3" /> Notas internas
                </span>
                {!editingNote && (
                  <button
                    onClick={() => { setNoteText(contact.notes || ''); setEditingNote(true) }}
                    className="text-xs text-[#1565C0] hover:underline flex items-center gap-0.5"
                  >
                    <Pencil className="w-3 h-3" /> Editar
                  </button>
                )}
              </div>

              {editingNote ? (
                <div>
                  <textarea
                    className="w-full border border-input rounded-lg px-2 py-1.5 text-xs h-20 resize-none focus:outline-none focus:ring-1 focus:ring-[#1565C0]"
                    value={noteText}
                    onChange={e => setNoteText(e.target.value)}
                    placeholder="Anote observações sobre este contato..."
                    autoFocus
                  />
                  {noteError && <p className="text-xs text-red-600 mt-1">{noteError}</p>}
                  <div className="flex gap-1 mt-1">
                    <Button size="sm" className="h-6 text-xs bg-[#1565C0]" onClick={handleSaveNote} disabled={updateMutation.isPending}>
                      {updateMutation.isPending ? 'Salvando…' : 'Salvar'}
                    </Button>
                    <Button size="sm" variant="ghost" className="h-6 text-xs" onClick={() => { setEditingNote(false); setNoteError(null) }}>
                      Cancelar
                    </Button>
                  </div>
                </div>
              ) : (
                <p className="text-xs text-gray-500 bg-gray-50 rounded-lg p-2 min-h-10 whitespace-pre-wrap">
                  {contact.notes || <span className="text-gray-300 italic">Sem notas</span>}
                </p>
              )}
            </div>

            {/* Data de criação */}
            <div className="flex items-center gap-1.5 text-xs text-gray-400 pt-1">
              <Clock className="w-3 h-3" />
              Contato desde {new Date(contact.createdAt).toLocaleDateString('pt-BR')}
            </div>
          </>
        )}

        {/* ABA: VARIÁVEIS */}
        {activeSection === 'vars' && (
          <div>
            <p className="text-xs text-gray-400 mb-3">
              Dados coletados pelas intenções do agente durante os atendimentos.
            </p>
            {vars.length === 0 ? (
              <div className="text-center py-6">
                <Variable className="w-8 h-8 text-gray-200 mx-auto mb-2" />
                <p className="text-xs text-gray-400">Nenhuma variável coletada ainda</p>
              </div>
            ) : (
              <div className="space-y-2">
                {vars.map(([key, value]) => (
                  <div key={key} className="bg-gray-50 rounded-lg px-3 py-2">
                    <div className="flex items-center gap-1 mb-0.5">
                      <Hash className="w-2.5 h-2.5 text-gray-400" />
                      <span className="text-xs font-medium text-gray-500">{key}</span>
                    </div>
                    <span className="text-xs text-gray-800 font-semibold">{String(value)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* ABA: HISTÓRICO */}
        {activeSection === 'history' && (
          <div>
            {!history ? (
              <div className="flex items-center justify-center py-8">
                <Loader2 className="w-5 h-5 animate-spin text-gray-300" />
              </div>
            ) : history.length === 0 ? (
              <div className="text-center py-6">
                <MessageSquare className="w-8 h-8 text-gray-200 mx-auto mb-2" />
                <p className="text-xs text-gray-400">Nenhum atendimento anterior</p>
              </div>
            ) : (
              <div className="space-y-2">
                {history.map((conv: any) => (
                  <div key={conv.id} className="bg-gray-50 rounded-lg px-3 py-2">
                    <div className="flex items-center justify-between mb-1">
                      <span className="text-xs font-medium text-gray-700">{conv.agent?.name}</span>
                      <Badge className={cn('text-xs', statusColors[conv.status])}>
                        {statusLabels[conv.status]}
                      </Badge>
                    </div>
                    <div className="flex items-center gap-2 text-xs text-gray-400">
                      <span>{channelLabel(conv.channel?.type)}</span>
                      <span>·</span>
                      <span>{new Date(conv.startedAt).toLocaleDateString('pt-BR')}</span>
                    </div>
                    {conv.interactionCount > 0 && (
                      <p className="text-xs text-gray-400 mt-0.5">{conv.interactionCount} interações · {conv.creditsUsed} créditos</p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

// ─── Página principal do Chat ─────────────────────────────────────────────────
function ChatPageContent() {
  const qc = useQueryClient()
  const searchParams = useSearchParams()
  const { workspace } = useAuthStore()
  const [selected, setSelected] = useState<any>(null)
  const [filter, setFilter] = useState('all')
  const [search, setSearch] = useState('')
  const [showNewConversation, setShowNewConversation] = useState(false)
  const [channelFilter, setChannelFilter] = useState('all')
  const [listFilter, setListFilter] = useState('all')
  const [showManageLists, setShowManageLists] = useState(false)
  const { data: contactLists } = useContactLists()
  const listasDoContato = useMemo(() => listsByContact(contactLists), [contactLists])
  const [showProfile, setShowProfile] = useState(false)
  const messagesEndRef = useRef<HTMLDivElement>(null)

  useSocketConnect()

  // Chegou de "Iniciar conversa" na tela de Contatos — busca e seleciona
  // essa conversa específica. Não é preciso mais ler requiresTemplate da
  // URL aqui: `precisaTemplate` abaixo recalcula isso sempre que `selected`
  // muda, cobrindo também o caso de clicar direto numa conversa já
  // existente na lista lateral (que não passa por essa URL).
  useEffect(() => {
    const conversationId = searchParams.get('conversationId')
    if (!conversationId) return
    api.get(`/conversations/${conversationId}`).then(res => setSelected(res.data)).catch(() => {})
  }, [searchParams])

  const handleNewMessage = useCallback((data: { conversationId: string; message: any }) => {
    qc.setQueryData(['messages', data.conversationId], (old: any) => {
      if (!old) return old
      const exists = old.data?.some((m: any) => m.id === data.message.id)
      if (exists) return old
      return { ...old, data: [...(old.data || []), data.message] }
    })

    // O backend sempre incrementa unreadCount ao salvar a mensagem, mesmo se
    // a conversa já estiver aberta na tela — então, se estiver aberta, temos
    // que zerar de novo no servidor (GET /conversations/:id), senão esse
    // incremento "fantasma" volta a aparecer na próxima vez que a lista for
    // recarregada, mesmo o operador já tendo visto/respondido a mensagem.
    if (data.message.role === 'USER') {
      setSelected((prev: any) => {
        const isOpen = prev?.id === data.conversationId
        if (isOpen) {
          api.get(`/conversations/${data.conversationId}`).catch(() => {})
        } else {
          // Toca som de notificação
          playNotificationSound()
          // Incrementa na lista em cache
          qc.setQueryData(['conversations', filter, search, channelFilter, listFilter], (old: any) => {
            if (!old) return old
            return {
              ...old,
              data: old.data?.map((c: any) =>
                c.id === data.conversationId
                  ? { ...c, unreadCount: (c.unreadCount || 0) + 1 }
                  : c
              ),
            }
          })
        }
        return prev
      })
    }

    qc.invalidateQueries({ queryKey: ['conversations'] })
  }, [qc, filter, search, channelFilter, listFilter])

  const handleConversationUpdated = useCallback((conv: any) => {
    qc.setQueryData(['conversations', filter, search, channelFilter, listFilter], (old: any) => {
      if (!old) return old
      return { ...old, data: old.data?.map((c: any) => c.id === conv.id ? { ...c, ...conv } : c) }
    })
    setSelected((prev: any) => prev?.id === conv.id ? { ...prev, ...conv } : prev)
  }, [filter, search, channelFilter, listFilter])

  const handleMessageDeleted = useCallback((data: { conversationId: string; messageId: string }) => {
    qc.setQueryData(['messages', data.conversationId], (old: any) => {
      if (!old) return old
      return {
        ...old,
        data: old.data?.map((m: any) => m.id === data.messageId ? { ...m, deletedAt: new Date().toISOString() } : m),
      }
    })
  }, [qc])

  useSocketEvent('message:new', handleNewMessage)
  useSocketEvent('conversation:updated', handleConversationUpdated)
  useSocketEvent('message:deleted', handleMessageDeleted)

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [selected?.id])

  const { data: channels } = useQuery({
    queryKey: ['channels'],
    queryFn: () => api.get('/channels').then(r => r.data),
  })

  const { data: conversations } = useQuery({
    queryKey: ['conversations', filter, search, channelFilter, listFilter],
    queryFn: () => api.get('/conversations', {
      params: {
        status: filter !== 'all' && filter !== 'mine' ? filter : undefined,
        assignedToMe: filter === 'mine' ? 'true' : undefined,
        search: search || undefined,
        channelId: channelFilter !== 'all' ? channelFilter : undefined,
        listId: listFilter !== 'all' ? listFilter : undefined,
      },
    }).then(r => r.data),
  })

  // Quantas mensagens recentes carregar (o botão "Ver anteriores" aumenta)
  const [msgLimit, setMsgLimit] = useState(100)
  useEffect(() => { setMsgLimit(100) }, [selected?.id])
  const { data: msgs } = useQuery({
    // sem o limite na chave: os handlers de tempo real usam ['messages', id]
    queryKey: ['messages', selected?.id],
    queryFn: () => api.get(`/conversations/${selected.id}/messages?limit=${msgLimit}`).then(r => r.data),
    enabled: !!selected,
  })
  const { refetch: refetchMsgs } = { refetch: () => qc.invalidateQueries({ queryKey: ['messages', selected?.id] }) }
  useEffect(() => { if (msgLimit > 100) refetchMsgs() }, [msgLimit]) // eslint-disable-line react-hooks/exhaustive-deps

  // Mesma regra do backend (POST /conversations/start): no WhatsApp, texto
  // livre só é entregue depois que o CLIENTE escreveu primeiro. Recalculada
  // aqui a cada troca de conversa/carregamento de mensagens — antes isso só
  // vinha de um parâmetro `requiresTemplate=1` na URL, setado apenas quando
  // a conversa era aberta a partir de "Iniciar conversa" em Contatos; ao
  // clicar direto numa conversa já existente na lista lateral do Chat, essa
  // detecção nunca rodava e o composer de texto livre aparecia mesmo sem o
  // cliente ter respondido ainda — mensagem enviada, mas nunca entregue.
  const precisaTemplate = useMemo(() => {
    if (!selected || selected.channel?.type !== 'WHATSAPP') return false
    if (!msgs?.data) return false
    // Também vale quando a janela de 24h da Meta fechou: a última mensagem do
    // cliente tem mais de 24h e texto livre seria recusado (erro 131047).
    // vem do servidor (não depende de quantas mensagens estão carregadas)
    // + as mensagens já carregadas: respostas que chegam em tempo real entram
    // na lista, mas o campo do servidor só atualiza no próximo carregamento.
    const doServidor = msgs.lastUserMessageAt ? new Date(msgs.lastUserMessageAt).getTime() : 0
    const carregadas = (msgs.data ?? [])
      .filter((m: any) => m.role === 'USER')
      .reduce((max: number, m: any) => Math.max(max, new Date(m.createdAt).getTime()), 0)
    const ultimaDoCliente = Math.max(doServidor, carregadas)
    if (!ultimaDoCliente) return true
    return Date.now() - ultimaDoCliente > 24 * 60 * 60 * 1000
  }, [selected, msgs])

  useEffect(() => {
    if (msgs) messagesEndRef.current?.scrollIntoView({ behavior: 'instant' })
  }, [msgs])

  const assumeMutation = useMutation({
    mutationFn: (id: string) => api.post(`/conversations/${id}/assume`),
    onSuccess: (res) => { setSelected((p: any) => p ? { ...p, ...res.data } : p); qc.invalidateQueries({ queryKey: ['conversations'] }) },
  })
  const transferMutation = useMutation({
    mutationFn: ({ id, to }: { id: string; to: 'human' | 'ai' }) => api.post(`/conversations/${id}/transfer`, { to }),
    onSuccess: (res) => { setSelected((p: any) => p ? { ...p, ...res.data } : p); qc.invalidateQueries({ queryKey: ['conversations'] }) },
  })
  const closeMutation = useMutation({
    mutationFn: (id: string) => api.post(`/conversations/${id}/close`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['conversations'] }); setSelected(null) },
  })
  const mudarStatus = (id: string, novo: string) => {
    if (novo === 'HUMAN_ACTIVE') assumeMutation.mutate(id)
    else if (novo === 'AI_ACTIVE') transferMutation.mutate({ id, to: 'ai' })
    else if (novo === 'WAITING_HUMAN') transferMutation.mutate({ id, to: 'human' })
    else if (novo === 'CLOSED') closeMutation.mutate(id)
  }
  const deleteMessageMutation = useMutation({
    mutationFn: (messageId: string) => api.delete(`/conversations/${selected.id}/messages/${messageId}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['messages', selected?.id] }),
  })

  // Exporta a conversa com data/hora completa de cada mensagem (não só HH:mm),
  // para servir de comprovante/transcrição em auditorias.
  const exportConversation = async () => {
    if (!selected) return
    const res = await api.get(`/conversations/${selected.id}/messages/export`, { responseType: 'blob' })
    const url = URL.createObjectURL(res.data)
    const a = document.createElement('a')
    a.href = url
    a.download = `conversa-${selected.protocol || selected.id}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  const tabs = [
    { key: 'all', label: 'Todos' },
    { key: 'WAITING_HUMAN', label: 'Em espera' },
    { key: 'AI_ACTIVE', label: 'IA ativa' },
    { key: 'mine', label: 'Meus' },
  ]

  // Seleciona conversa e zera badge de não lidas — local (cache) e no
  // servidor (GET /conversations/:id já zera unreadCount no banco), senão
  // o número volta a aparecer assim que a lista é recarregada.
  const handleSelectConversation = useCallback((conv: any) => {
    setSelected(conv)
    if ((conv.unreadCount || 0) > 0) {
      qc.setQueryData(['conversations', filter, search, channelFilter, listFilter], (old: any) => {
        if (!old) return old
        return {
          ...old,
          data: old.data?.map((c: any) =>
            c.id === conv.id ? { ...c, unreadCount: 0 } : c
          ),
        }
      })
      api.get(`/conversations/${conv.id}`).then(() => qc.invalidateQueries({ queryKey: ['unread-count'] })).catch(() => {})
    }
  }, [qc, filter, search, channelFilter, listFilter])

  return (
    <div className="h-full flex -m-4 md:-m-6 bg-white rounded-lg overflow-hidden border border-gray-200">
      <ManageListsDialog open={showManageLists} onClose={() => setShowManageLists(false)} />
      <NewConversationDialog
        open={showNewConversation}
        onClose={() => setShowNewConversation(false)}
        onStarted={(conv) => { setSelected(conv); qc.invalidateQueries({ queryKey: ['conversations'] }) }}
      />

      {/* Coluna 1 — Lista (oculta no mobile quando conversa selecionada) */}
      <div className={cn('border-r border-gray-100 flex flex-col shrink-0 w-full md:w-72', selected ? 'hidden md:flex' : 'flex')}>
        <div className="p-3 border-b border-gray-100">
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
              <Input placeholder="Buscar conversa..." className="pl-9 h-8 text-sm" value={search} onChange={e => setSearch(e.target.value)} />
            </div>
            <button
              onClick={() => setShowNewConversation(true)}
              className="h-8 w-8 shrink-0 rounded-lg bg-[#1565C0] text-white flex items-center justify-center hover:bg-[#0D47A1]"
              title="Nova conversa"
              aria-label="Nova conversa"
            >
              <Plus className="w-4 h-4" />
            </button>
          </div>
          {(channels?.length || 0) > 1 && (
            <select
              className="w-full text-xs border border-gray-200 rounded-md px-2 py-1.5 mt-2 text-gray-700 bg-white"
              value={channelFilter}
              onChange={e => setChannelFilter(e.target.value)}
            >
              <option value="all">Todos os canais</option>
              {(channels || []).map((c: any) => (
                <option key={c.id} value={c.id}>{channelLabel(c.type)} — {c.name}</option>
              ))}
            </select>
          )}
          <div className="flex gap-1 mt-2">
            {tabs.map(t => (
              <button key={t.key} onClick={() => setFilter(t.key)}
                className={cn('text-xs px-2 py-1 rounded-md flex-1 transition-colors', filter === t.key ? 'bg-[#1565C0] text-white' : 'text-gray-500 hover:bg-gray-50')}>
                {t.label}
              </button>
            ))}
          </div>
          <ListFilterBar lists={contactLists ?? []} active={listFilter} onChange={setListFilter} onManage={() => setShowManageLists(true)} />
        </div>

        <div className="flex-1 overflow-y-auto">
          {conversations?.data?.length === 0 && (
            <div className="text-center py-12">
              <MessageSquare className="w-10 h-10 text-gray-200 mx-auto mb-2" />
              <p className="text-sm text-gray-400">Nenhuma conversa</p>
            </div>
          )}
          {(conversations?.data || []).map((conv: any) => (
            <button key={conv.id} onClick={() => handleSelectConversation(conv)}
              className={cn('w-full text-left p-3 border-b border-gray-50 hover:bg-gray-50 transition-colors', selected?.id === conv.id ? 'bg-blue-50 border-l-2 border-l-[#1565C0]' : '')}>
              <div className="flex items-start justify-between gap-2">
                <ChannelIcon type={conv.channel?.type} className="w-7 h-7 shrink-0 mt-0.5" />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 mb-0.5">
                    <span className={cn('font-medium text-sm truncate', (conv.unreadCount || 0) > 0 ? 'text-gray-900 font-semibold' : 'text-gray-900')}>
                      {conv.contact?.name || conv.contact?.phone || 'Desconhecido'}
                    </span>
                    </div>
                  <p className="text-[11px] text-gray-400 truncate mb-0.5" title={(conv.contact?.variables as any)?.site || undefined}>{origemLabel(conv)}</p>
                  <p className={cn('text-xs truncate', (conv.unreadCount || 0) > 0 ? 'text-gray-700 font-medium' : 'text-gray-400')}>
                    {conv.messages?.[0]?.content || 'Sem mensagens'}
                  </p>
                  {(listasDoContato.get(conv.contactId) ?? []).length > 0 && (
                    <div className="flex flex-wrap gap-1 mt-1">
                      {(listasDoContato.get(conv.contactId) ?? []).map((l) => (
                        <span key={l.id} className="text-[10px] leading-none px-1.5 py-0.5 rounded-full text-white" style={{ background: l.color }}>{l.name}</span>
                      ))}
                    </div>
                  )}
                </div>
                <div className="flex flex-col items-end gap-1 shrink-0">
                  <Badge className={cn('text-xs', statusColors[conv.status])}>{statusLabels[conv.status]}</Badge>
                  {(conv.unreadCount || 0) > 0 && (
                    <span className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-[#1565C0] text-white text-[10px] font-bold">
                      {conv.unreadCount > 9 ? '9+' : conv.unreadCount}
                    </span>
                  )}
                </div>
              </div>
              <p className="text-xs text-gray-300 mt-1">{formatDateTime(conv.updatedAt)}</p>
            </button>
          ))}
        </div>
      </div>

      {/* Coluna 2 — Conversa */}
      {selected ? (
        <div className="flex-1 flex flex-col min-w-0">
          <div className="px-4 py-3 border-b border-gray-100 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 min-w-0">
              <button
                onClick={() => setSelected(null)}
                className="md:hidden p-1 rounded-lg text-gray-400 hover:bg-gray-100 shrink-0"
              >
                <ChevronLeft className="w-5 h-5" />
              </button>
            <ChannelIcon type={selected.channel?.type} className="w-8 h-8 shrink-0" />
            <div className="min-w-0">
              <h3 className="font-semibold text-gray-900 truncate">{selected.contact?.name || selected.contact?.phone || 'Desconhecido'}</h3>
              <p className="text-xs text-gray-400">
                {origemLabel(selected)} ·{' '}
                <span className={cn('font-medium', {
                  'text-blue-600': selected.status === 'AI_ACTIVE',
                  'text-yellow-600': selected.status === 'WAITING_HUMAN',
                  'text-green-600': selected.status === 'HUMAN_ACTIVE',
                  'text-gray-500': selected.status === 'CLOSED',
                })}>
                  {statusLabels[selected.status]}
                </span>
              </p>
            </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {selected.contactId && <AddToListButton contactId={selected.contactId} onManage={() => setShowManageLists(true)} />}
              <select
                value={selected.status}
                title="Mudar status da conversa"
                onChange={(e) => mudarStatus(selected.id, e.target.value)}
                className="h-7 text-xs border border-gray-200 rounded-md px-1 bg-white text-gray-600"
              >
                <option value="AI_ACTIVE">IA Ativa</option>
                <option value="WAITING_HUMAN">Em Espera</option>
                <option value="HUMAN_ACTIVE">Humano</option>
                <option value="CLOSED">Encerrada (atendido)</option>
              </select>
              {selected.status === 'WAITING_HUMAN' && (
                <Button size="sm" onClick={() => assumeMutation.mutate(selected.id)} disabled={assumeMutation.isPending} className="bg-green-600 hover:bg-green-700 text-white h-7 text-xs">
                  <UserCheck className="w-3 h-3 mr-1" />Assumir
                </Button>
              )}
              {selected.status === 'AI_ACTIVE' && (
                <Button size="sm" onClick={() => assumeMutation.mutate(selected.id)} disabled={assumeMutation.isPending} className="bg-green-600 hover:bg-green-700 text-white h-7 text-xs">
                  <UserCheck className="w-3 h-3 mr-1" />Assumir
                </Button>
              )}
              {selected.status === 'HUMAN_ACTIVE' && (
                <Button size="sm" variant="outline" onClick={() => transferMutation.mutate({ id: selected.id, to: 'ai' })} disabled={transferMutation.isPending} className="h-7 text-xs text-blue-600 border-blue-200 hover:bg-blue-50">
                  <RotateCcw className="w-3 h-3 mr-1" />Para IA
                </Button>
              )}
              {selected.status !== 'CLOSED' && (
                <Button size="sm" variant="outline" onClick={() => closeMutation.mutate(selected.id)} disabled={closeMutation.isPending} className="h-7 text-xs text-red-500 border-red-200 hover:bg-red-50">
                  <X className="w-3 h-3 mr-1" />Encerrar
                </Button>
              )}
              <button
                onClick={exportConversation}
                className="p-1.5 rounded-lg border border-gray-200 text-gray-400 hover:bg-gray-50 transition-colors"
                title="Exportar conversa (data/hora completa de cada mensagem)"
              >
                <Download className="w-4 h-4" />
              </button>
              <button
                onClick={() => setShowProfile(p => !p)}
                className={cn('p-1.5 rounded-lg border transition-colors', showProfile ? 'bg-blue-50 border-blue-200 text-[#1565C0]' : 'border-gray-200 text-gray-400 hover:bg-gray-50')}
                title="Ver perfil do contato"
              >
                <ChevronRight className={cn('w-4 h-4 transition-transform', showProfile ? 'rotate-180' : '')} />
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-3">
            {msgs && msgs.total > (msgs.data?.length ?? 0) && (
              <div className="text-center py-2">
                <button className="text-xs text-blue-600 hover:underline" onClick={() => setMsgLimit(l => l + 200)}>
                  Ver mensagens anteriores ({msgs.total - msgs.data.length})
                </button>
              </div>
            )}
            {(msgs?.data || []).map((msg: any, i: number, all: any[]) => {
              const showDaySeparator = i === 0 || new Date(msg.createdAt).toDateString() !== new Date(all[i - 1].createdAt).toDateString()
              return (
              <div key={msg.id}>
                {showDaySeparator && (
                  <div className="flex justify-center py-2">
                    <span className="text-[11px] font-medium text-gray-400 bg-gray-50 border border-gray-100 rounded-full px-3 py-1">
                      {formatDayLabel(msg.createdAt)}
                    </span>
                  </div>
                )}
              <div className={cn('group flex items-center gap-1.5', msg.role === 'USER' ? 'justify-start' : msg.role === 'SYSTEM' ? 'justify-center' : 'justify-end')}>
                {msg.role === 'SYSTEM' ? (
                  <span className="text-xs text-gray-400 bg-gray-50 border border-gray-100 rounded-full px-3 py-1">{msg.content}</span>
                ) : msg.deletedAt ? (
                  <div className={cn('max-w-xs lg:max-w-sm rounded-2xl px-4 py-2.5 text-sm italic text-gray-400 border border-dashed border-gray-200',
                    msg.role === 'USER' ? 'bg-gray-50' : 'bg-gray-50')}>
                    Mensagem apagada
                  </div>
                ) : (
                  <>
                    {msg.role === 'HUMAN' && (
                      <button
                        onClick={() => { if (confirm('Excluir esta mensagem? Se possível, ela também será apagada no WhatsApp do cliente.')) deleteMessageMutation.mutate(msg.id) }}
                        className="opacity-0 group-hover:opacity-100 transition-opacity p-1 rounded-full text-gray-300 hover:text-red-500 hover:bg-red-50 shrink-0"
                        title="Excluir mensagem"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <div className={cn('max-w-xs lg:max-w-sm rounded-2xl px-4 py-2.5 text-sm',
                      msg.role === 'USER' ? 'bg-gray-100 text-gray-800' :
                      msg.role === 'HUMAN' ? 'bg-green-600 text-white' : 'bg-[#1565C0] text-white')}>
                      {msg.role === 'ASSISTANT' && (
                        <div className="flex items-center gap-1 mb-1 opacity-70"><Bot className="w-3 h-3" /><span className="text-xs">IA</span></div>
                      )}
                      {msg.mediaUrl && msg.mediaType === 'audio' && (
                        <audio controls src={msg.mediaUrl} className="mb-1.5 max-w-full" />
                      )}
                      {msg.mediaUrl && msg.mediaType === 'image' && (
                        <a href={msg.mediaUrl} target="_blank" rel="noopener noreferrer">
                          <img src={msg.mediaUrl} alt="Imagem enviada" className="mb-1.5 max-w-full rounded-lg" />
                        </a>
                      )}
                      {msg.mediaUrl && msg.mediaType && msg.mediaType !== 'audio' && msg.mediaType !== 'image' && (
                        <a href={msg.mediaUrl} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1.5 mb-1.5 underline text-sm">
                          <FileText className="w-3.5 h-3.5" />{msg.metadata?.fileName ? `Abrir ${msg.metadata.fileName}` : 'Ver documento'}
                        </a>
                      )}
                      {!msg.mediaUrl && msg.mediaType && msg.mediaType !== 'audio' && msg.metadata?.mediaError && (
                        <div className="flex items-center gap-1 mb-1.5 text-xs bg-amber-500/20 text-amber-900 rounded-lg px-2 py-1">
                          <AlertTriangle className="w-3 h-3 shrink-0" />
                          <span>O cliente enviou {msg.mediaType === 'document' ? 'um documento' : 'um arquivo'}{msg.metadata?.fileName ? ` (${msg.metadata.fileName})` : ''}, mas não foi possível baixá-lo. Peça para reenviar ou abra pelo WhatsApp.</span>
                        </div>
                      )}
                      {msg.content && <p className="whitespace-pre-wrap">{msg.content}</p>}
                      {msg.metadata?.sendError && (
                        <div className="flex items-center gap-1 mt-1.5 text-xs bg-red-500/20 text-red-50 rounded-lg px-2 py-1">
                          <AlertTriangle className="w-3 h-3 shrink-0" />
                          <span>Não enviada: {msg.metadata.sendError}</span>
                        </div>
                      )}
                      <div className={cn('text-xs mt-1 opacity-60', msg.role !== 'USER' ? 'text-right' : '')} title={formatDateTime(msg.createdAt)}>
                        {new Date(msg.createdAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
                      </div>
                    </div>
                  </>
                )}
              </div>
              </div>
              )
            })}
            <div ref={messagesEndRef} />
          </div>

          {(selected.status === 'AI_ACTIVE' || selected.status === 'WAITING_HUMAN') && (
            <div className="px-4 py-3 border-t border-gray-100 bg-gray-50 flex items-center justify-between gap-3">
              <p className="text-xs text-gray-500">
                {selected.status === 'AI_ACTIVE'
                  ? 'A IA está atendendo esta conversa. Para escrever você mesmo, assuma o atendimento.'
                  : 'Este cliente aguarda um atendente. Assuma para responder.'}
              </p>
              <Button size="sm" onClick={() => assumeMutation.mutate(selected.id)} disabled={assumeMutation.isPending} className="bg-green-600 hover:bg-green-700 text-white h-8 text-xs shrink-0">
                <UserCheck className="w-3.5 h-3.5 mr-1" />Assumir e responder
              </Button>
            </div>
          )}

          {selected.status === 'HUMAN_ACTIVE' && (
            precisaTemplate ? (
              <>
                <div className="flex items-start gap-2 px-4 py-2.5 bg-amber-50 border-t border-amber-200 text-xs text-amber-800">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>
                    <strong>Janela de 24h do WhatsApp fechada.</strong> Este cliente não escreve há mais de 24h, então o WhatsApp só entrega um template aprovado. Quando ele responder, você volta a conversar livremente.
                  </span>
                </div>
                <TemplateSelector
                  // key por conversa: sem isso o formulário guardava o nome/variáveis da conversa anterior
                  // (ex.: abrir o Glaucio depois da Cris e o template sair "Olá Cris…" para o Glaucio)
                  key={selected.id}
                  channelId={selected.channelId}
                  conversationId={selected.id}
                  contactName={selected.contact?.name}
                  agentName={channels?.find((c: any) => c.id === selected.channelId)?.agentChannels?.[0]?.agent?.name}
                  workspaceName={workspace?.name}
                />
              </>
            ) : (
              <MessageComposer
                conversationId={selected.id}
                onSent={() => qc.invalidateQueries({ queryKey: ['messages', selected.id] })}
              />
            )
          )}
        </div>
      ) : (
        <div className="flex-1 flex items-center justify-center">
          <div className="text-center">
            <MessageSquare className="w-16 h-16 text-gray-200 mx-auto mb-4" />
            <h3 className="text-lg font-semibold text-gray-700 mb-2">Moderação de atendimentos</h3>
            <p className="text-gray-400 text-sm">Selecione uma conversa para visualizar</p>
          </div>
        </div>
      )}

      {/* Coluna 3 — Perfil do contato */}
      {selected && showProfile && selected.contactId && (
        <ContactPanel contactId={selected.contactId} />
      )}
    </div>
  )
}

export default function ChatPage() {
  return (
    <Suspense fallback={null}>
      <ChatPageContent />
    </Suspense>
  )
}
