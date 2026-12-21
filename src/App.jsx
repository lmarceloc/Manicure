import { useEffect, useMemo, useRef, useState } from 'react'
import Modal from './components/Modal.jsx'
import { supabase } from './lib/supabase.js'

const NAV_ITEMS = [
  { id: 'agenda', label: 'Agenda' },
  { id: 'clientes', label: 'Clientes' },
  { id: 'servicos', label: 'Serviços' },
  { id: 'faturamento', label: 'Faturamento' },
]

const STATUS_STYLES = {
  pendente: 'bg-amber-500 text-white border border-amber-700',
  confirmado: 'bg-emerald-600 text-white border border-emerald-800',
  concluido: 'bg-red-600 text-white border border-red-800',
  cancelado: 'bg-gray-300/15 text-gray-200 border border-gray-300/40',
}

const STATUS_LABELS = {
  pendente: 'Agendado',
  confirmado: 'Confirmado',
  concluido: 'Concluído',
  cancelado: 'Cancelado',
}

const CURRENCY = new Intl.NumberFormat('pt-BR', {
  style: 'currency',
  currency: 'BRL',
})

const createClientForm = () => ({
  nome_completo: '',
  telefone: '',
  observacoes: '',
})

const createServiceForm = () => ({
  nome: '',
  duracao_minutos: '',
  ativo: true,
})

const createAgendamentoForm = (dateValue) => ({
  cliente_id: '',
  servico_id: '',
  valor_cobrado: '',
  valor_editado: false,
  data: dateValue,
  hora_inicio: '09:00',
  status: 'pendente',
  observacoes: '',
  pacote_items: [],
  servicos_extras: [],
  recorrente: false,
  recorrencia_ate: '',
})

const toLocalDateInput = (value) => {
  const date = value ? new Date(value) : new Date()
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000)
  return local.toISOString().slice(0, 10)
}

const toLocalTimeInput = (value) => {
  const date = new Date(value)
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000)
  return local.toISOString().slice(11, 16)
}

const parseDateValue = (value) => {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return new Date(`${value}T00:00:00`)
  }
  return new Date(value)
}

const formatDate = (value) =>
  new Intl.DateTimeFormat('pt-BR', {
    weekday: 'short',
    day: '2-digit',
    month: 'short',
  }).format(parseDateValue(value))

const formatTime = (value) =>
  new Intl.DateTimeFormat('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(value))

// Serviços adicionais (botão "+"); o principal continua em servico_id.
// Entradas vazias são selects que ainda não foram preenchidos no formulário.
const getServicosExtrasIds = (agendamento) =>
  Array.isArray(agendamento?.servicos_extras) ? agendamento.servicos_extras.filter(Boolean) : []

const getNomesServicosExtras = (agendamento, servicos) =>
  getServicosExtrasIds(agendamento)
    .map((id) => servicos.find((item) => item.id === id)?.nome)
    .filter(Boolean)

// "Mão + Pé": serviço principal seguido dos adicionais
const getNomesServicos = (agendamento, servicos) => {
  const principal =
    agendamento?.servico ?? servicos.find((item) => item.id === agendamento?.servico_id)
  return [principal?.nome || 'Serviço', ...getNomesServicosExtras(agendamento, servicos)].join(
    ' + '
  )
}

// Mesma mensagem do lembrete automático do n8n (enviado às 12h), para o envio manual
const buildMensagemConfirmacao = (agendamento, pacoteSessao, servicos) => {
  const inicio = new Date(agendamento.data_hora_inicio)
  const tz = { timeZone: 'America/Sao_Paulo' }
  const dataFormatada = inicio.toLocaleDateString('pt-BR', {
    ...tz,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  })
  const horaFormatada = inicio.toLocaleTimeString('pt-BR', {
    ...tz,
    hour: '2-digit',
    minute: '2-digit',
  })
  const primeiroNome = (agendamento.cliente?.nome_completo || 'Cliente').trim().split(' ')[0]

  let servicoMensagem
  if (!pacoteSessao) {
    servicoMensagem = agendamento.servico?.nome || 'Atendimento de Manicure'
  } else if (pacoteSessao.sessao === 1) {
    servicoMensagem = 'NOVO PACOTE'
  } else {
    servicoMensagem = `Pacote ${pacoteSessao.sessao}/${pacoteSessao.totalPacote}`
  }
  servicoMensagem = [servicoMensagem, ...getNomesServicosExtras(agendamento, servicos)].join(' + ')

  // O n8n sempre envia na véspera ("amanhã"); no envio manual o dia pode ser outro
  const diaKey = (date) => date.toLocaleDateString('en-CA', tz)
  const hoje = new Date()
  const amanha = new Date(hoje.getTime() + 24 * 60 * 60 * 1000)
  let quando = `o dia ${dataFormatada}`
  let despedida = 'Até breve! ✨'
  if (diaKey(inicio) === diaKey(amanha)) {
    quando = 'amanhã'
    despedida = 'Até amanhã! ✨'
  } else if (diaKey(inicio) === diaKey(hoje)) {
    quando = 'hoje'
    despedida = 'Até mais tarde! ✨'
  }

  return (
    'Olá, *' + primeiroNome + '*! Tudo bem? 💅✨\n\n' +
    'Seu horário está confirmado para ' + quando + ':\n\n' +
    '📅 *' + dataFormatada + '*\n' +
    '⏰ *' + horaFormatada + '*\n' +
    '💅 *' + servicoMensagem + '*\n\n' +
    'Será um prazer recebê-la! Para manter seu horário, ' +
    'peço que confirme sua presença, por favor.\n\n' +
    despedida
  )
}

const combineDateTime = (date, time) => {
  if (!date || !time) return null
  const local = new Date(`${date}T${time}:00`)
  return local.toISOString()
}

const addWeeksToDate = (dateValue, weeks) => {
  const date = new Date(`${dateValue}T00:00:00`)
  date.setDate(date.getDate() + weeks * 7)
  return toLocalDateInput(date)
}

// Aceita só YYYY-MM-DD completo e com ano plausível; o input de data emite
// valores parciais (ex.: 0002-09-24) enquanto o ano é digitado.
const isPlausibleDate = (value) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return false
  const year = Number(value.slice(0, 4))
  if (year < 2000 || year > 2100) return false
  const date = new Date(`${value}T00:00:00`)
  return !Number.isNaN(date.getTime()) && toLocalDateInput(date) === value
}

const startOfWeek = (dateValue) => {
  const date = new Date(`${dateValue}T00:00:00`)
  const day = (date.getDay() + 6) % 7
  date.setDate(date.getDate() - day)
  return date
}

const endOfWeek = (dateValue) => {
  const start = startOfWeek(dateValue)
  const end = new Date(start)
  end.setDate(start.getDate() + 6)
  return end
}

const WORK_START_MINUTES = 8 * 60
const WORK_END_MINUTES = 20 * 60
const SLOT_MINUTES = 30

const timeToMinutes = (timeValue) => {
  if (!timeValue) return null
  const [hours, minutes] = timeValue.split(':').map(Number)
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return null
  return hours * 60 + minutes
}

const minutesToTime = (minutes) => {
  const safeMinutes = Math.max(0, minutes)
  const hours = String(Math.floor(safeMinutes / 60)).padStart(2, '0')
  const mins = String(safeMinutes % 60).padStart(2, '0')
  return `${hours}:${mins}`
}

// Duração total do atendimento: serviço principal + adicionais
const getServicoDuracao = (agendamento, servicos) => {
  const principal =
    agendamento?.servico?.duracao_minutos ??
    servicos.find((item) => item.id === agendamento?.servico_id)?.duracao_minutos ??
    60
  const extras = getServicosExtrasIds(agendamento).reduce(
    (total, id) =>
      total + (Number(servicos.find((item) => item.id === id)?.duracao_minutos) || 0),
    0
  )
  return (Number(principal) || 0) + extras
}

// Quantidade de itens marcados em pacote_items (0 quando vazio ou inválido)
const countPacoteItemsMarcados = (pacoteItems, totalSlots) => {
  if (!Array.isArray(pacoteItems)) return 0
  return Math.min(pacoteItems.filter((value) => value === true).length, totalSlots)
}

// Regra do lembrete do n8n: sessão atual = sessão do último concluído anterior + 1.
// Sem anterior, ou anterior com o pacote cheio, começa um novo pacote.
const getProximaSessaoPacote = (sessaoAnterior, totalSlots) =>
  !sessaoAnterior || sessaoAnterior >= totalSlots ? 1 : sessaoAnterior + 1

const buildPacoteItems = (totalSlots, sessao) =>
  Array(totalSlots).fill(false).map((_, i) => i < sessao)

const parseCurrencyNumber = (value) => {
  if (typeof value === 'number') return value
  const rawValue = String(value ?? '').trim()
  if (!rawValue) return NaN

  const normalized = rawValue.includes(',')
    ? rawValue.replace(/\./g, '').replace(',', '.')
    : rawValue
  const numericValue = Number(normalized.replace(/[^\d.-]/g, ''))
  return Number.isFinite(numericValue) ? numericValue : NaN
}

const getValorAgendamento = (agendamento, servicos) => {
  const valorAgendamento = Number(agendamento?.valor_cobrado)
  if (Number.isFinite(valorAgendamento)) return valorAgendamento

  const valorServico = Number(
    agendamento?.servico?.valor ??
    servicos.find((item) => item.id === agendamento?.servico_id)?.valor ??
    0
  )
  return Number.isFinite(valorServico) ? valorServico : 0
}

const getAppointmentRange = (agendamento, servicos) => {
  const startMinutes = timeToMinutes(toLocalTimeInput(agendamento.data_hora_inicio))
  let endMinutes = timeToMinutes(toLocalTimeInput(agendamento.data_hora_fim))
  if (!Number.isFinite(endMinutes) || endMinutes === startMinutes) {
    const duracao = Number(getServicoDuracao(agendamento, servicos)) || 60
    endMinutes = (startMinutes ?? 0) + duracao
  }
  return {
    start: startMinutes ?? 0,
    end: endMinutes ?? 0,
  }
}

const getOccupiedSlots = (appointmentsForDay, servicos) => {
  return appointmentsForDay
    .filter((item) => item.status !== 'cancelado')
    .map((item) => getAppointmentRange(item, servicos))
    .sort((a, b) => a.start - b.start)
    .map((range) => `${minutesToTime(range.start)} - ${minutesToTime(range.end)}`)
}

const getAvailableTimes = (duration, appointmentsForDay, excludeId, servicos) => {
  const safeDuration = Number(duration) || 0
  const normalizedRanges = appointmentsForDay
    .filter((item) => item.id !== excludeId && item.status !== 'cancelado')
    .map((item) => getAppointmentRange(item, servicos))

  const startLimit = WORK_START_MINUTES
  const endLimit = WORK_END_MINUTES
  const available = []

  if (!safeDuration) return []

  for (let start = startLimit; start + safeDuration <= endLimit; start += SLOT_MINUTES) {
    const end = start + safeDuration
    const hasOverlap = normalizedRanges.some((range) => start < range.end && end > range.start)
    if (!hasOverlap) {
      available.push(minutesToTime(start))
    }
  }

  return available
}

const servicosPacoteSemTotalAvisados = new Set()

// Número de agendamentos do pacote (servicos.total_sessoes); 0 quando o serviço é avulso.
const getPacoteTotalByService = (servico) => {
  if (!servico?.é_pacote) return 0

  const total = Number(servico.total_sessoes)
  if (!Number.isInteger(total) || total < 2) {
    if (!servicosPacoteSemTotalAvisados.has(servico.id)) {
      servicosPacoteSemTotalAvisados.add(servico.id)
      console.warn(
        `Serviço "${servico.nome}" está com é_pacote = true, mas total_sessoes = ${servico.total_sessoes}; tratado como avulso.`
      )
    }
    return 0
  }
  return total
}

const waitForSaveAnimation = async (startedAt, duration = 1000) => {
  const remaining = duration - (Date.now() - startedAt)
  if (remaining > 0) {
    await new Promise((resolve) => setTimeout(resolve, remaining))
  }
}

function SaveButton({ loading, onClick, loadingLabel = 'Salvando...', type = 'button', className = '' }) {
  return (
    <button
      type={type}
      className={`btn-confirm save-button ${className} ${loading ? 'save-button-loading' : ''}`}
      onClick={onClick}
      disabled={loading}
      aria-busy={loading}
    >
      {loading ? (
        <span className="save-button-content">
          <span className="save-spinner" aria-hidden="true" />
          <span>{loadingLabel}</span>
          <span className="save-spark save-spark-one" aria-hidden="true" />
          <span className="save-spark save-spark-two" aria-hidden="true" />
          <span className="save-spark save-spark-three" aria-hidden="true" />
        </span>
      ) : (
        'Salvar'
      )}
    </button>
  )
}

function LoginScreen() {
  const [email, setEmail] = useState('')
  const [senha, setSenha] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  const handleSubmit = async (event) => {
    event.preventDefault()
    setError('')
    setLoading(true)
    const startedAt = Date.now()

    const { error: loginError } = await supabase.auth.signInWithPassword({
      email: email.trim(),
      password: senha,
    })

    await waitForSaveAnimation(startedAt, 1500)

    if (loginError) {
      setError('Email ou senha inválidos.')
      setLoading(false)
    }
  }

  return (
    <main className="relative flex min-h-svh items-center justify-center overflow-hidden px-4 py-8">
      <div className="pointer-events-none absolute -top-24 left-1/2 h-72 w-72 -translate-x-1/2 rounded-full bg-sky-400/20 blur-3xl" />
      <div className="pointer-events-none absolute right-0 top-40 h-64 w-64 rounded-full bg-emerald-400/10 blur-3xl" />
      <div className="pointer-events-none absolute bottom-0 left-0 h-72 w-72 rounded-full bg-rose-400/10 blur-3xl" />

      <form
        className="glass-panel relative w-full max-w-md rounded-3xl p-6 shadow-2xl md:p-8"
        onSubmit={handleSubmit}
      >
        <div className="mb-8">
          <p className="label">Agenda Aline Bukowski Nail</p>
          <h1 className="mt-2 text-2xl font-semibold">Entrar</h1>
        </div>

        <div className="space-y-4">
          <div>
            <label className="label" htmlFor="login-email">Email</label>
            <input
              id="login-email"
              type="email"
              className="input mt-2"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              autoComplete="email"
              required
            />
          </div>
          <div>
            <label className="label" htmlFor="login-senha">Senha</label>
            <input
              id="login-senha"
              type="password"
              className="input mt-2"
              value={senha}
              onChange={(event) => setSenha(event.target.value)}
              autoComplete="current-password"
              required
            />
          </div>
        </div>

        {error ? (
          <p className="mt-4 rounded-xl border border-rose-400/40 bg-rose-500/10 px-3 py-2 text-sm text-rose-100">
            {error}
          </p>
        ) : null}

        <div className="mt-6 w-full">
          {loading ? (
            <SaveButton loading loadingLabel="Entrando..." type="submit" className="w-full" />
          ) : (
            <button type="submit" className="btn-primary w-full">Entrar</button>
          )}
        </div>
      </form>
    </main>
  )
}

export default function App() {
  const [session, setSession] = useState(null)
  const [authLoading, setAuthLoading] = useState(true)
  const [activeTab, setActiveTab] = useState('agenda')
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const hasLoadedRef = useRef(false)
  const loadSeqRef = useRef(0)
  const userIdRef = useRef(null)

  const today = toLocalDateInput(new Date())
  const [selectedDate, setSelectedDate] = useState(today)
  const [dateDraft, setDateDraft] = useState(today)
  const [agendaMode, setAgendaMode] = useState('dia')
  const [weekFocusDate, setWeekFocusDate] = useState(today)

  const [clientes, setClientes] = useState([])
  const [servicos, setServicos] = useState([])
  const [agendamentos, setAgendamentos] = useState([])

  const [clientSearch, setClientSearch] = useState('')
  const [clientModalOpen, setClientModalOpen] = useState(false)
  const [editingClient, setEditingClient] = useState(null)
  const [clientForm, setClientForm] = useState(createClientForm())

  const [serviceModalOpen, setServiceModalOpen] = useState(false)
  const [editingService, setEditingService] = useState(null)
  const [serviceForm, setServiceForm] = useState(createServiceForm())

  const [agendamentoModalOpen, setAgendamentoModalOpen] = useState(false)
  const [editingAgendamento, setEditingAgendamento] = useState(null)
  const [agendamentoForm, setAgendamentoForm] = useState(createAgendamentoForm(today))
  const [rescheduleTimes, setRescheduleTimes] = useState({})
  const [reschedulingIds, setReschedulingIds] = useState([])
  const [savingAgendamento, setSavingAgendamento] = useState(false)
  const [savingClient, setSavingClient] = useState(false)
  const [savingService, setSavingService] = useState(false)
  const weekScrollRef = useRef(null)

  const [periodoInicio, setPeriodoInicio] = useState(() => {
    const date = new Date()
    date.setDate(date.getDate() - 29)
    return toLocalDateInput(date)
  })
  const [periodoFim, setPeriodoFim] = useState(today)
  const [faturamentoView, setFaturamentoView] = useState('historico')

  // Primeira carga mostra "Carregando dados..."; recargas mantêm a tela e só
  // mostram "Atualizando...". Resposta de busca antiga (seq) é descartada.
  const loadData = async () => {
    const seq = ++loadSeqRef.current
    const firstLoad = !hasLoadedRef.current
    if (firstLoad) setLoading(true)
    else setRefreshing(true)
    setError('')

    let results
    try {
      results = await Promise.all([
        supabase.from('clientes').select('*').order('nome_completo', { ascending: true }),
        supabase.from('servicos').select('*').order('nome', { ascending: true }),
        supabase
          .from('agendamentos')
          .select('*, cliente:clientes(*), servico:servicos(*)')
          .order('data_hora_inicio', { ascending: true }),
      ])
    } catch (loadError) {
      console.error('Erro inesperado ao carregar dados:', loadError)
      results = null
    }

    if (seq !== loadSeqRef.current) return

    const [clientesRes, servicosRes, agendamentosRes] = results || []
    if (!results || clientesRes.error || servicosRes.error || agendamentosRes.error) {
      setError(
        firstLoad
          ? 'Não foi possível carregar os dados do Supabase.'
          : 'Não foi possível atualizar os dados. Mostrando a última versão carregada.'
      )
      setLoading(false)
      setRefreshing(false)
      return
    }

    setClientes(clientesRes.data || [])
    setServicos(servicosRes.data || [])
    setAgendamentos(agendamentosRes.data || [])
    hasLoadedRef.current = true
    setLoading(false)
    setRefreshing(false)
  }

  useEffect(() => {
    let mounted = true

    supabase.auth.getSession().then(({ data: { session: currentSession } }) => {
      if (!mounted) return
      userIdRef.current = currentSession?.user?.id ?? null
      setSession(currentSession)
      setAuthLoading(false)
    })

    // O Supabase emite SIGNED_IN toda vez que a aba volta a ficar visível e
    // TOKEN_REFRESHED a cada renovação; o atraso de 1,5 s é só para login de
    // um usuário diferente do atual.
    let signInTimeout
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, currentSession) => {
      const nextUserId = currentSession?.user?.id ?? null
      clearTimeout(signInTimeout)

      const applySession = () => {
        userIdRef.current = nextUserId
        setSession(currentSession)
        setAuthLoading(false)
      }

      if (event === 'SIGNED_IN' && nextUserId !== userIdRef.current) {
        signInTimeout = setTimeout(applySession, 1500)
        return
      }

      applySession()
    })

    return () => {
      mounted = false
      clearTimeout(signInTimeout)
      subscription.unsubscribe()
    }
  }, [])

  const sessionUserId = session?.user?.id

  useEffect(() => {
    if (sessionUserId) {
      loadData()
      return
    }

    // Logout: descarta busca em andamento e limpa os dados do usuário anterior.
    loadSeqRef.current += 1
    hasLoadedRef.current = false
    setClientes([])
    setServicos([])
    setAgendamentos([])
    setError('')
    setRefreshing(false)
    setLoading(true)
  }, [sessionUserId])

  useEffect(() => {
    setDateDraft(selectedDate)
  }, [selectedDate])

  useEffect(() => {
    if (agendaMode === 'semana') {
      setWeekFocusDate(selectedDate)
    }
  }, [agendaMode, selectedDate])

  const agendaFiltrada = useMemo(() => {
    if (agendaMode === 'semana') {
      return agendamentos.filter(
        (item) => toLocalDateInput(item.data_hora_inicio) === weekFocusDate
      )
    }

    return agendamentos.filter(
      (item) => toLocalDateInput(item.data_hora_inicio) === selectedDate
    )
  }, [agendamentos, agendaMode, selectedDate, weekFocusDate])

  const agendaAgrupada = useMemo(() => {
    const map = new Map()
    agendaFiltrada.forEach((item) => {
      const dayKey = toLocalDateInput(item.data_hora_inicio)
      if (!map.has(dayKey)) map.set(dayKey, [])
      map.get(dayKey).push(item)
    })
    return Array.from(map.entries()).sort(([a], [b]) => (a > b ? 1 : -1))
  }, [agendaFiltrada])

  const weekDays = useMemo(() => {
    const start = startOfWeek(selectedDate)
    return Array.from({ length: 7 }).map((_, index) => {
      const date = new Date(start)
      date.setDate(start.getDate() + index)
      return toLocalDateInput(date)
    })
  }, [selectedDate])

  const clientesFiltrados = useMemo(() => {
    const term = clientSearch.toLowerCase()
    return clientes.filter(
      (cliente) =>
        cliente.nome_completo.toLowerCase().includes(term) ||
        cliente.telefone.toLowerCase().includes(term)
    )
  }, [clientes, clientSearch])

  const faturamentoFiltrado = useMemo(() => {
    return agendamentos.filter((item) => {
      if (item.status !== 'concluido') return false
      const dateStr = toLocalDateInput(item.data_hora_inicio)
      return dateStr >= periodoInicio && dateStr <= periodoFim
    })
  }, [agendamentos, periodoInicio, periodoFim])

  const servicosById = useMemo(() => {
    const map = new Map()
    servicos.forEach((item) => map.set(item.id, item))
    return map
  }, [servicos])

  // Sessão do pacote (1-based) de cada agendamento de pacote.
  // Não concluído: quantidade de true do último concluído anterior da mesma cliente e
  // serviço + 1, igual ao lembrete do n8n.
  // Concluído: usa o próprio pacote_items quando tem ao menos 1 true; concluídos antigos
  // zerados exibem a sessão exibida do anterior + 1 (só para exibição, não entra no cálculo
  // dos próximos).
  const pacoteSessaoById = useMemo(() => {
    const sessoes = new Map()
    const ultimoMarcadosByKey = new Map()
    const ultimaSessaoExibidaByKey = new Map()

    const sorted = [...agendamentos].sort(
      (a, b) => new Date(a.data_hora_inicio) - new Date(b.data_hora_inicio)
    )

    sorted.forEach((item) => {
      if (!item.cliente_id || !item.servico_id) return
      const servico = item.servico ?? servicosById.get(item.servico_id)
      const totalPacote = getPacoteTotalByService(servico)
      if (!totalPacote) return

      const key = `${item.cliente_id}:${item.servico_id}`
      if (item.status === 'concluido') {
        const marcados = countPacoteItemsMarcados(item.pacote_items, totalPacote)
        const sessao =
          marcados > 0
            ? marcados
            : getProximaSessaoPacote(ultimaSessaoExibidaByKey.get(key), totalPacote)
        ultimoMarcadosByKey.set(key, marcados)
        ultimaSessaoExibidaByKey.set(key, sessao)
        sessoes.set(item.id, { sessao, totalPacote })
      } else {
        const sessao = getProximaSessaoPacote(ultimoMarcadosByKey.get(key), totalPacote)
        sessoes.set(item.id, { sessao, totalPacote })
      }
    })

    return sessoes
  }, [agendamentos, servicosById])

  // Faturamento soma o valor_cobrado gravado (null = 0); o valor do pacote já é
  // gravado na sessão 1 e as demais sessões ficam com 0.
  const getValorFaturamento = (item) => {
    const valor = Number(item.valor_cobrado)
    return Number.isFinite(valor) ? valor : 0
  }

  const totalReceita = faturamentoFiltrado.reduce(
    (total, item) => total + getValorFaturamento(item),
    0
  )

  const atendimentosFaturados = faturamentoFiltrado.filter((item) => getValorFaturamento(item) > 0)

  const ticketMedio =
    atendimentosFaturados.length > 0 ? totalReceita / atendimentosFaturados.length : 0

  const faturamentoPorDia = useMemo(() => {
    if (!periodoInicio || !periodoFim || periodoInicio > periodoFim) return []

    const valoresPorDia = new Map()
    faturamentoFiltrado.forEach((item) => {
      const dateKey = toLocalDateInput(item.data_hora_inicio)
      valoresPorDia.set(dateKey, (valoresPorDia.get(dateKey) || 0) + getValorFaturamento(item))
    })

    const dias = []
    const date = parseDateValue(periodoInicio)
    const endDate = parseDateValue(periodoFim)
    while (date <= endDate) {
      const dateKey = toLocalDateInput(date)
      dias.push({
        dateKey,
        label: new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit' }).format(date),
        value: valoresPorDia.get(dateKey) || 0,
      })
      date.setDate(date.getDate() + 1)
    }
    return dias
  }, [faturamentoFiltrado, periodoInicio, periodoFim])

  const maiorFaturamentoDiario = Math.max(...faturamentoPorDia.map((item) => item.value), 0)

  const resetClientForm = () => setClientForm(createClientForm())
  const resetServiceForm = () => setServiceForm(createServiceForm())
  const resetAgendamentoForm = () => setAgendamentoForm(createAgendamentoForm(selectedDate))

  const openNewClient = () => {
    resetClientForm()
    setEditingClient(null)
    setClientModalOpen(true)
  }

  const openEditClient = (cliente) => {
    setEditingClient(cliente)
    setClientForm({
      nome_completo: cliente.nome_completo || '',
      telefone: cliente.telefone || '',
      observacoes: cliente.observacoes || '',
    })
    setClientModalOpen(true)
  }

  const saveClient = async () => {
    if (!clientForm.nome_completo.trim() || !clientForm.telefone.trim()) {
      setError('Preencha nome e telefone da cliente.')
      return
    }

    const startedAt = Date.now()
    setSavingClient(true)
    try {
      const payload = {
        nome_completo: clientForm.nome_completo.trim(),
        telefone: clientForm.telefone.trim(),
        observacoes: clientForm.observacoes.trim() || null,
      }

      const response = editingClient
        ? await supabase.from('clientes').update(payload).eq('id', editingClient.id)
        : await supabase.from('clientes').insert({ ...payload, user_id: session.user.id })

      if (response.error) {
        setError('Não foi possível salvar a cliente.')
        return
      }

      await waitForSaveAnimation(startedAt)
      setClientModalOpen(false)
      resetClientForm()
      await loadData()
    } finally {
      await waitForSaveAnimation(startedAt)
      setSavingClient(false)
    }
  }

  const deleteClient = async () => {
    if (!editingClient) return

    const confirmed = window.confirm(
      `Tem certeza que deseja excluir a cliente "${editingClient.nome_completo}"?`
    )
    if (!confirmed) return

    const response = await supabase.from('clientes').delete().eq('id', editingClient.id)

    if (response.error) {
      if (response.error.code === '23503') {
        setError('Não foi possível excluir: a cliente possui agendamentos vinculados.')
      } else {
        setError('Não foi possível excluir a cliente.')
      }
      return
    }

    setClientModalOpen(false)
    setEditingClient(null)
    resetClientForm()
    await loadData()
  }

  const openNewService = () => {
    resetServiceForm()
    setEditingService(null)
    setServiceModalOpen(true)
  }

  const openEditService = (servico) => {
    setEditingService(servico)
    setServiceForm({
      nome: servico.nome || '',
      duracao_minutos: servico.duracao_minutos ?? '',
      ativo: servico.ativo ?? true,
    })
    setServiceModalOpen(true)
  }

  const saveService = async () => {
    if (!serviceForm.nome.trim()) {
      setError('Informe o nome do serviço.')
      return
    }
    const duracao = Number(serviceForm.duracao_minutos)

    if (!duracao) {
      setError('Informe duração válida.')
      return
    }

    const startedAt = Date.now()
    setSavingService(true)
    try {
      const payload = {
        nome: serviceForm.nome.trim(),
        valor: editingService?.valor ?? 0,
        duracao_minutos: duracao,
        ativo: Boolean(serviceForm.ativo),
      }

      const response = editingService
        ? await supabase.from('servicos').update(payload).eq('id', editingService.id)
        : await supabase.from('servicos').insert({ ...payload, user_id: session.user.id })

      if (response.error) {
        setError('Não foi possível salvar o serviço.')
        return
      }

      await waitForSaveAnimation(startedAt)
      setServiceModalOpen(false)
      resetServiceForm()
      await loadData()
    } finally {
      await waitForSaveAnimation(startedAt)
      setSavingService(false)
    }
  }

  const toggleServiceStatus = async (servico) => {
    const response = await supabase
      .from('servicos')
      .update({ ativo: !servico.ativo })
      .eq('id', servico.id)

    if (response.error) {
      setError('Não foi possível atualizar o serviço.')
      return
    }
    await loadData()
  }

  const openNewAgendamento = () => {
    resetAgendamentoForm()
    setEditingAgendamento(null)
    setAgendamentoModalOpen(true)
  }

  const openEditAgendamento = (agendamento) => {
    const valorAgendamento = getValorAgendamento(agendamento, servicos)
    setEditingAgendamento(agendamento)
    setAgendamentoForm({
      cliente_id: agendamento.cliente_id || '',
      servico_id: agendamento.servico_id || '',
      valor_cobrado: String(valorAgendamento ?? ''),
      valor_editado: false,
      data: toLocalDateInput(agendamento.data_hora_inicio),
      hora_inicio: toLocalTimeInput(agendamento.data_hora_inicio),
      status: agendamento.status || 'pendente',
      observacoes: agendamento.observacoes || '',
      pacote_items: agendamento.pacote_items || [],
      servicos_extras: getServicosExtrasIds(agendamento),
      recorrente: false,
      recorrencia_ate: '',
    })
    setAgendamentoModalOpen(true)
  }

  const addServicoExtra = () => {
    setAgendamentoForm((prev) => ({ ...prev, servicos_extras: [...prev.servicos_extras, ''] }))
  }

  const updateServicoExtra = (index, servicoId) => {
    setAgendamentoForm((prev) => ({
      ...prev,
      servicos_extras: prev.servicos_extras.map((id, i) => (i === index ? servicoId : id)),
    }))
  }

  const removeServicoExtra = (index) => {
    setAgendamentoForm((prev) => ({
      ...prev,
      servicos_extras: prev.servicos_extras.filter((_, i) => i !== index),
    }))
  }

  // Sessão do pacote de um agendamento sendo concluído: true do último concluído anterior
  // da mesma cliente e serviço + 1 (regra do lembrete do n8n). null quando não é pacote.
  // O pacote é pago inteiro na sessão 1; as demais sessões valem 0.
  const getSessaoPacoteAoConcluir = (form) => {
    const servico = servicos.find((item) => item.id === form.servico_id)
    const totalSlots = getPacoteTotalByService(servico)
    const inicio = combineDateTime(form.data, form.hora_inicio)
    if (!servico?.é_pacote || !totalSlots || !form.cliente_id || !inicio) return null

    const concluidoAnterior = agendamentos
      .filter(
        (a) =>
          a.cliente_id === form.cliente_id &&
          a.servico_id === form.servico_id &&
          a.status === 'concluido' &&
          a.id !== editingAgendamento?.id &&
          new Date(a.data_hora_inicio) < new Date(inicio)
      )
      .sort((a, b) => new Date(b.data_hora_inicio) - new Date(a.data_hora_inicio))[0]
    const marcadosAnterior = countPacoteItemsMarcados(concluidoAnterior?.pacote_items, totalSlots)
    const sessao = getProximaSessaoPacote(marcadosAnterior, totalSlots)

    return {
      sessao,
      totalSlots,
      valorSessao: sessao === 1 ? Number(servico.valor) || 0 : 0,
    }
  }

  const updateAgendamentoField = (field, value) => {
    setAgendamentoForm((prev) => {
      const next = { ...prev, [field]: value }
      if (field === 'valor_cobrado') next.valor_editado = true
      if (field === 'servico_id' && !editingAgendamento) {
        const servico = servicos.find((item) => item.id === value)
        const totalPacote = getPacoteTotalByService(servico)
        next.pacote_items = totalPacote > 0 ? Array(totalPacote).fill(false) : []
      }

      // Ao concluir um pacote, sugere o valor da sessão, sem sobrescrever o que foi digitado
      const isConcluindo =
        next.status === 'concluido' && editingAgendamento?.status !== 'concluido'
      if (
        isConcluindo &&
        !next.valor_editado &&
        ['status', 'cliente_id', 'servico_id', 'data', 'hora_inicio'].includes(field)
      ) {
        const pacote = getSessaoPacoteAoConcluir(next)
        if (pacote) next.valor_cobrado = String(pacote.valorSessao)
      }
      return next
    })
  }

  const horarioFim = useMemo(() => {
    const servico = servicos.find((item) => item.id === agendamentoForm.servico_id)
    if (!servico || !agendamentoForm.data || !agendamentoForm.hora_inicio) return ''
    const start = new Date(`${agendamentoForm.data}T${agendamentoForm.hora_inicio}:00`)
    const end = new Date(start.getTime() + getServicoDuracao(agendamentoForm, servicos) * 60000)
    return formatTime(end)
  }, [agendamentoForm, servicos])

  const clearRescheduleTime = (id) => {
    setRescheduleTimes((prev) => {
      if (!(id in prev)) return prev
      const next = { ...prev }
      delete next[id]
      return next
    })
  }

  const saveAgendamento = async () => {
    if (savingAgendamento) return
    setSavingAgendamento(true)
    const startedAt = Date.now()

    try {
      console.log('Salvando agendamento...', agendamentoForm)
      if (!agendamentoForm.cliente_id || !agendamentoForm.servico_id) {
        setError('Selecione cliente e serviço.')
        console.log('Erro: cliente_id ou servico_id não preenchidos')
        return
      }
      const valorCobrado = agendamentoForm.valor_cobrado
        ? parseCurrencyNumber(agendamentoForm.valor_cobrado)
        : null
      if (agendamentoForm.valor_cobrado && (!Number.isFinite(valorCobrado) || valorCobrado < 0)) {
        setError('Informe um valor válido para o atendimento.')
        return
      }
      if (!agendamentoForm.data || !agendamentoForm.hora_inicio) {
        setError('Informe data e hora de início.')
        return
      }
      if (!editingAgendamento && agendamentoForm.recorrente && !agendamentoForm.recorrencia_ate) {
        setError('Informe até qual data o agendamento deve se repetir.')
        return
      }
      if (
        !editingAgendamento &&
        agendamentoForm.recorrente &&
        agendamentoForm.recorrencia_ate < agendamentoForm.data
      ) {
        setError('A data final deve ser igual ou posterior à data inicial.')
        return
      }
      const servico = servicos.find((item) => item.id === agendamentoForm.servico_id)
      const servicosExtras = getServicosExtrasIds(agendamentoForm)
      const duracaoTotal = getServicoDuracao(
        { servico_id: agendamentoForm.servico_id, servicos_extras: servicosExtras },
        servicos
      )
      const recurrenceEndDate = agendamentoForm.recorrente
        ? agendamentoForm.recorrencia_ate
        : agendamentoForm.data
      const dates = []
      let weekIndex = 0
      let recurringDate = addWeeksToDate(agendamentoForm.data, weekIndex)
      while (recurringDate <= recurrenceEndDate) {
        dates.push(recurringDate)
        weekIndex += 1
        recurringDate = addWeeksToDate(agendamentoForm.data, weekIndex)
      }
      const totalSlots = getPacoteTotalByService(servico)
      const isPacote = servico?.é_pacote && totalSlots > 0
      // Concluindo agora: criado já como concluído, ou editado de outro status para concluído
      const isConcluindoPacote =
        isPacote &&
        agendamentoForm.status === 'concluido' &&
        editingAgendamento?.status !== 'concluido'
      const emptyPacoteItems = isPacote ? Array(totalSlots).fill(false) : []
      const pacoteItems = isPacote ? emptyPacoteItems : agendamentoForm.pacote_items || []

      const getPacoteItemsAoConcluir = (date) => {
        const pacote = getSessaoPacoteAoConcluir({ ...agendamentoForm, data: date })
        return pacote ? buildPacoteItems(pacote.totalSlots, pacote.sessao) : pacoteItems
      }

      const payloads = dates.map((date) => {
        const inicio = combineDateTime(date, agendamentoForm.hora_inicio)
        const fim = servico
          ? new Date(
            new Date(`${date}T${agendamentoForm.hora_inicio}:00`).getTime() +
            duracaoTotal * 60000
          ).toISOString()
          : inicio

        return {
          cliente_id: agendamentoForm.cliente_id,
          servico_id: agendamentoForm.servico_id,
          servicos_extras: servicosExtras,
          user_id: session.user.id,
          valor_cobrado: valorCobrado,
          data_hora_inicio: inicio,
          data_hora_fim: fim,
          status: agendamentoForm.status,
          observacoes: agendamentoForm.observacoes.trim() || null,
          pacote_items: isConcluindoPacote ? getPacoteItemsAoConcluir(date) : pacoteItems,
        }
      })

      // Na edição, só grava pacote_items quando o agendamento está sendo concluído agora;
      // nos demais casos preserva o que já está no banco (ex.: preenchido pelo n8n).
      if (editingAgendamento && !isConcluindoPacote) {
        delete payloads[0].pacote_items
      }

      let agendamentoId
      if (editingAgendamento) {
        const response = await supabase.from('agendamentos').update(payloads[0]).eq('id', editingAgendamento.id)
        if (response.error) {
          console.error('Erro ao atualizar agendamento:', response.error)
          setError('Não foi possível salvar o agendamento.')
          return
        }
        agendamentoId = editingAgendamento.id
      } else {
        const response = await supabase.from('agendamentos').insert(payloads).select()
        if (response.error) {
          console.error('Erro ao inserir agendamento:', response.error)
          setError('Não foi possível salvar o agendamento.')
          return
        }
        agendamentoId = response.data?.[0]?.id

        if (servico?.é_pacote && response.data?.length) {
          const pacotePayloads = response.data.map((agendamento) => ({
            agendamento_id: agendamento.id,
            user_id: session.user.id,
            item_1: false,
            item_2: false,
            item_3: false,
            item_4: false,
          }))
          const { error: insertError } = await supabase
            .from('pacote_agendamentos')
            .insert(pacotePayloads)

          if (insertError) {
            console.error('Erro ao criar pacote_agendamentos:', insertError)
          }
        }
      }

      // Mantém o registro legado de pacote para novos agendamentos.
      const servicoAtual = servicos.find((s) => s.id === agendamentoForm.servico_id)
      if (servicoAtual?.é_pacote) {
        if (!editingAgendamento && !servico?.é_pacote) {
          const { error: insertError } = await supabase
            .from('pacote_agendamentos')
            .insert({
              agendamento_id: agendamentoId,
              user_id: session.user.id,
              item_1: false,
              item_2: false,
              item_3: false,
              item_4: false,
            })

          if (insertError) {
            console.error('Erro ao criar pacote_agendamentos:', insertError)
          }
        }
      }

      if (editingAgendamento) clearRescheduleTime(editingAgendamento.id)

      await waitForSaveAnimation(startedAt)
      setError('')
      setAgendamentoModalOpen(false)
      resetAgendamentoForm()
      await loadData()
    } finally {
      await waitForSaveAnimation(startedAt)
      setSavingAgendamento(false)
    }
  }

  const deleteAgendamento = async () => {
    if (!editingAgendamento) return

    const confirmed = window.confirm('Tem certeza que deseja excluir este agendamento?')
    if (!confirmed) return

    try {
      const { error: pacoteError } = await supabase
        .from('pacote_agendamentos')
        .delete()
        .eq('agendamento_id', editingAgendamento.id)

      if (pacoteError) {
        console.error('Erro ao excluir dados do pacote:', pacoteError)
        setError('Não foi possível excluir o agendamento.')
        return
      }

      const { error: agendamentoError } = await supabase
        .from('agendamentos')
        .delete()
        .eq('id', editingAgendamento.id)

      if (agendamentoError) {
        console.error('Erro ao excluir agendamento:', agendamentoError)
        setError('Não foi possível excluir o agendamento.')
        return
      }

      clearRescheduleTime(editingAgendamento.id)

      setError('')
      setAgendamentoModalOpen(false)
      setEditingAgendamento(null)
      resetAgendamentoForm()
      await loadData()
    } catch (error) {
      console.error('Erro inesperado ao excluir agendamento:', error)
      setError('Não foi possível excluir o agendamento.')
    }
  }

  const servicosAtivos = servicos.filter((servico) => servico.ativo)

  const scrollWeek = (direction) => {
    const container = weekScrollRef.current
    if (!container) return
    const amount = Math.max(220, Math.floor(container.clientWidth * 0.8))
    container.scrollBy({ left: direction * amount, behavior: 'smooth' })
  }

  const signOut = async () => {
    await supabase.auth.signOut()
  }

  if (authLoading) {
    return <div className="flex min-h-svh items-center justify-center text-slate-600">Carregando...</div>
  }

  if (!session) {
    return <LoginScreen />
  }

  const updateRescheduleTime = (id, value) => {
    setRescheduleTimes((prev) => ({ ...prev, [id]: value }))
  }

  const saveReschedule = async (agendamento, newTime) => {
    const currentTime = toLocalTimeInput(agendamento.data_hora_inicio)
    if (!newTime || newTime === currentTime) return

    const dateKey = toLocalDateInput(agendamento.data_hora_inicio)
    const duracao = Number(getServicoDuracao(agendamento, servicos)) || 60
    const dayAppointments = agendamentos.filter(
      (item) => toLocalDateInput(item.data_hora_inicio) === dateKey
    )
    const availableTimes = getAvailableTimes(duracao, dayAppointments, agendamento.id, servicos)
    if (!availableTimes.includes(newTime)) {
      setError('Horário indisponível para essa duração.')
      return
    }
    const inicio = combineDateTime(dateKey, newTime)
    const fim = new Date(
      new Date(`${dateKey}T${newTime}:00`).getTime() + duracao * 60000
    ).toISOString()

    setReschedulingIds((prev) => [...prev, agendamento.id])
    try {
      const { error } = await supabase
        .from('agendamentos')
        .update({ data_hora_inicio: inicio, data_hora_fim: fim })
        .eq('id', agendamento.id)

      if (error) {
        setError('Não foi possível trocar o horário.')
        return
      }

      clearRescheduleTime(agendamento.id)
      await loadData()
    } finally {
      setReschedulingIds((prev) => prev.filter((id) => id !== agendamento.id))
    }
  }

  return (
    <div className="min-h-svh">
      <div className="relative overflow-clip">
        <div className="pointer-events-none absolute -top-24 left-1/2 h-72 w-72 -translate-x-1/2 rounded-full bg-sky-400/20 blur-3xl" />
        <div className="pointer-events-none absolute right-0 top-40 h-64 w-64 rounded-full bg-emerald-400/10 blur-3xl" />
        <div className="pointer-events-none absolute bottom-0 left-0 h-72 w-72 rounded-full bg-rose-400/10 blur-3xl" />

        <div className="mx-auto flex min-h-svh w-full max-w-5xl justify-center gap-6 px-4 py-6 md:px-8">
          <aside className="hidden w-64 flex-col gap-6 md:flex">
            <nav className="glass-panel rounded-3xl p-3">
              {NAV_ITEMS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`flex w-full items-center justify-between rounded-2xl px-4 py-3 text-left text-sm font-semibold transition ${activeTab === item.id
                      ? 'bg-white/20 text-white shadow-glow'
                      : 'text-white/70 hover:bg-white/10 hover:text-white'
                    }`}
                >
                  {item.label}
                </button>
              ))}
            </nav>
          </aside>

          <div className="flex w-full min-w-0 max-w-4xl flex-col gap-6">
            <header className="glass-panel grid grid-cols-[1fr_auto] items-center gap-3 rounded-3xl p-4 sm:flex sm:justify-between md:px-6">
              <div>
                <p className="label">Bem-vinda</p>
                <h2 className="text-lg font-semibold md:text-2xl"> Aline</h2>
              </div>
              <div className="contents sm:flex sm:items-center sm:gap-3">
                <button
                  type="button"
                  className="btn-outline md:hidden"
                  onClick={() => setDrawerOpen(true)}
                >
                  Menu
                </button>
                <button type="button" className="btn-confirm" onClick={openNewAgendamento}>
                  Novo agendamento
                </button>
                <button type="button" className="btn-ghost" onClick={signOut}>
                  Sair
                </button>
              </div>
            </header>

            {error ? (
              <div className="glass-panel rounded-2xl border border-rose-400/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-100">
                {error}
              </div>
            ) : null}

            {refreshing ? (
              <div
                role="status"
                aria-live="polite"
                className="pointer-events-none fixed left-1/2 top-3 z-40 -translate-x-1/2 rounded-full border border-white/10 bg-white/15 px-3 py-1 text-xs text-white/80 backdrop-blur"
              >
                Atualizando...
              </div>
            ) : null}

            {loading ? (
              <div className="glass-panel rounded-2xl px-6 py-12 text-center text-white/60">
                Carregando dados...
              </div>
            ) : null}

            {!loading && activeTab === 'agenda' ? (
              <section className="space-y-6">
                <div className="glass-card rounded-3xl p-4 md:p-6">
                  <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
                    <div>
                      <p className="label">Agenda</p>
                      <h3 className="text-xl font-semibold">Calendário {agendaMode}</h3>
                    </div>
                    <div className="flex flex-wrap items-center gap-3">
                      <button
                        type="button"
                        onClick={() => setAgendaMode('dia')}
                        className={`btn-outline ${agendaMode === 'dia' ? 'bg-white/20' : ''}`}
                      >
                        Dia
                      </button>
                      <button
                        type="button"
                        onClick={() => setAgendaMode('semana')}
                        className={`btn-outline ${agendaMode === 'semana' ? 'bg-white/20' : ''}`}
                      >
                        Semana
                      </button>
                      <input
                        type="date"
                        className="input min-w-[160px]"
                        value={dateDraft}
                        onChange={(event) => {
                          const { value } = event.target
                          setDateDraft(value)
                          if (isPlausibleDate(value)) setSelectedDate(value)
                        }}
                        onBlur={() => setDateDraft(selectedDate)}
                      />
                    </div>
                  </div>
                </div>

                {agendaMode === 'semana' ? (
                  <div className="glass-panel rounded-3xl p-4 md:p-6">
                    <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                      <div>
                        <h4 className="text-lg font-semibold">Visão rápida da semana</h4>
                        <span className="text-xs text-white/60">
                          Arraste para o lado para ver todos os dias.
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          className="btn-outline"
                          onClick={() => scrollWeek(-1)}
                        >
                          ‹
                        </button>
                        <button
                          type="button"
                          className="btn-outline"
                          onClick={() => scrollWeek(1)}
                        >
                          ›
                        </button>
                      </div>
                    </div>
                    <div
                      ref={weekScrollRef}
                      className="mt-4 flex gap-3 overflow-x-auto overscroll-x-contain pb-2 pt-1 snap-x snap-mandatory cursor-grab active:cursor-grabbing"
                    >
                      {weekDays.map((dayKey) => {
                        const dayItems = agendamentos.filter(
                          (item) => toLocalDateInput(item.data_hora_inicio) === dayKey
                        )
                        const slots = getOccupiedSlots(dayItems, servicos)
                        const isFocused = weekFocusDate === dayKey
                        return (
                          <button
                            key={dayKey}
                            type="button"
                            onClick={() => {
                              setSelectedDate(dayKey)
                              setWeekFocusDate(dayKey)
                            }}
                            className={`glass-card min-w-[220px] snap-start rounded-2xl p-4 text-left transition ${isFocused ? 'border border-sky-300/50 bg-white/15' : ''
                              }`}
                          >
                            <p className="text-sm font-semibold">{formatDate(dayKey)}</p>
                            <p className="text-xs text-white/50">{dayItems.length} ocupados</p>
                            <div className="mt-3 flex flex-wrap gap-2">
                              {slots.length === 0 ? (
                                <span className="text-xs text-white/40">Livre</span>
                              ) : (
                                slots.map((slot) => (
                                  <span
                                    key={`${dayKey}-${slot}`}
                                    className="rounded-full border border-white/10 bg-white/10 px-3 py-1 text-[11px] text-white/70"
                                  >
                                    {slot}
                                  </span>
                                ))
                              )}
                            </div>
                          </button>
                        )
                      })}
                    </div>
                  </div>
                ) : null}

                <div className="space-y-4">
                  {agendaAgrupada.length === 0 ? (
                    <div className="glass-panel rounded-2xl px-6 py-8 text-center text-white/60">
                      {agendaMode === 'semana'
                        ? 'Nenhum agendamento para o dia selecionado.'
                        : 'Nenhum agendamento neste período.'}
                    </div>
                  ) : null}

                  {agendaAgrupada.map(([dayKey, itens]) => {
                    const occupiedSlots = getOccupiedSlots(itens, servicos)
                    return (
                      <div key={dayKey} className="glass-panel rounded-3xl p-4 md:p-6">
                        <div className="flex items-center justify-between">
                          <h4 className="text-lg font-semibold">{formatDate(dayKey)}</h4>
                          <span className="text-xs text-white/60">{itens.length} atendimentos</span>
                        </div>
                        <div className="mt-3 flex flex-wrap gap-2">
                          {occupiedSlots.length === 0 ? (
                            <span className="text-xs text-white/50">Sem horários ocupados.</span>
                          ) : (
                            occupiedSlots.map((slot) => (
                              <span
                                key={`${dayKey}-${slot}`}
                                className="rounded-full border border-white/10 bg-white/10 px-3 py-1 text-[11px] text-white/70"
                              >
                                {slot}
                              </span>
                            ))
                          )}
                        </div>
                        <div className="mt-4 space-y-3">
                          {itens.map((item) => {
                            const duracao = getServicoDuracao(item, servicos)
                            const servicoAgendamento = item.servico ?? servicosById.get(item.servico_id)
                            const pacoteSessao = pacoteSessaoById.get(item.id)
                            // O pacote só avança quando o agendamento é concluído
                            const isPacoteNaoConcluido =
                              Boolean(pacoteSessao) &&
                              ['pendente', 'confirmado'].includes(item.status) &&
                              new Date(item.data_hora_fim || item.data_hora_inicio) < new Date()
                            // Pacote é pago inteiro na sessão 1; antes de concluir, o card mostra o
                            // valor previsto da sessão. Concluído mostra o valor_cobrado gravado.
                            const valorCard =
                              pacoteSessao && item.status !== 'concluido'
                                ? pacoteSessao.sessao === 1
                                  ? Number(servicoAgendamento?.valor) || 0
                                  : 0
                                : getValorAgendamento(item, servicos)
                            const availableTimes = getAvailableTimes(
                              duracao,
                              itens,
                              item.id,
                              servicos
                            )
                            const currentTime = toLocalTimeInput(item.data_hora_inicio)
                            const selectedTime = rescheduleTimes[item.id] || currentTime
                            const times = availableTimes.includes(currentTime)
                              ? availableTimes
                              : [currentTime, ...availableTimes]
                            const sortedTimes = times
                              .filter(Boolean)
                              .sort((a, b) => timeToMinutes(a) - timeToMinutes(b))
                            const isCanceled = item.status === 'cancelado'
                            const isSaving =
                              reschedulingIds.includes(item.id) ||
                              (savingAgendamento && editingAgendamento?.id === item.id)
                            const canSave =
                              selectedTime && selectedTime !== currentTime && !isCanceled && !isSaving
                            const hasAlternatives = availableTimes.some((time) => time !== currentTime)

                            return (
                              <div
                                key={item.id}
                                className="appointment-card flex flex-col gap-4 rounded-2xl border border-black/30 bg-[#ebeae8] px-2 py-4 md:flex-row md:items-center md:justify-between"
                              >
                                <div className="appointment-info rounded-xl bg-[#ebeae8] pl-2 pr-4">
                                  <p className="text-base text-white/60">
                                    {formatTime(item.data_hora_inicio)} ·{' '}
                                    {getNomesServicos(item, servicos)}
                                  </p>
                                  <p className="text-base font-semibold">
                                    {item.cliente?.nome_completo || 'Cliente'}
                                  </p>
                                  <p className="mt-2 text-base font-semibold text-emerald-600">
                                    {CURRENCY.format(valorCard)}
                                  </p>
                                  {pacoteSessao && (() => {
                                    const { sessao, totalPacote: total } = pacoteSessao
                                    // A sessão deste agendamento só conta como feita depois de concluída
                                    const isSessaoConcluida = item.status === 'concluido'
                                    const concluidas = isSessaoConcluida ? sessao : sessao - 1
                                    const computedItems = buildPacoteItems(total, concluidas)
                                    return (
                                      <div className="mt-3 space-y-2">
                                        <p className="text-xs font-semibold text-white/70">
                                          PACOTE {sessao}/{total}
                                        </p>
                                        <div className="flex flex-wrap gap-1">
                                          {computedItems.map((isCompleted, idx) => (
                                            <span
                                              key={idx}
                                              className={`h-6 w-6 rounded border flex items-center justify-center text-xs ${isCompleted
                                                  ? 'bg-emerald-500/40 border-emerald-400 text-emerald-200 font-semibold'
                                                  : 'bg-white/5 border-white/20 text-white/40'
                                                }`}
                                            >
                                              {isCompleted ? '✓' : '·'}
                                            </span>
                                          ))}
                                        </div>
                                        {isSessaoConcluida && sessao === total && (
                                          <p className="text-xs text-emerald-200">Pacote concluído.</p>
                                        )}
                                        {isPacoteNaoConcluido && (
                                          <p className="text-xs font-semibold text-amber-700">
                                            Não concluído: marque para avançar o pacote
                                          </p>
                                        )}
                                      </div>
                                    )
                                  })()}
                                </div>
                                <div className="flex flex-col gap-3 md:items-end">
                                  <div className="flex flex-wrap items-center gap-3">
                                    <span className={`badge ${STATUS_STYLES[item.status]}`}>
                                      {STATUS_LABELS[item.status]}
                                    </span>
                                    {item.cliente?.telefone ? (
                                      <a
                                        className="btn-confirm"
                                        href={`https://wa.me/${item.cliente.telefone.replace(/\D/g, '').startsWith('55') ? '' : '55'}${item.cliente.telefone.replace(/\D/g, '')}?text=${encodeURIComponent(
                                          buildMensagemConfirmacao(item, pacoteSessao, servicos)
                                        )}`}
                                        target="_blank"
                                        rel="noreferrer"
                                      >
                                        Confirmar horário
                                      </a>
                                    ) : (
                                      <button type="button" className="btn-confirm" disabled>
                                        Confirmar horário
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      className="btn-outline"
                                      disabled={isSaving}
                                      onClick={() => openEditAgendamento(item)}
                                    >
                                      Editar
                                    </button>
                                  </div>
                                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                                    <span className="text-xs text-white/60">Trocar horário</span>
                                    {isCanceled ? (
                                      <span className="text-xs text-white/40">
                                        Agendamento cancelado
                                      </span>
                                    ) : sortedTimes.length === 0 ? (
                                      <span className="text-xs text-white/40">
                                        Sem horários disponíveis
                                      </span>
                                    ) : (
                                      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                                        <select
                                          className="input sm:w-36"
                                          value={selectedTime}
                                          disabled={isCanceled || isSaving}
                                          onChange={(event) =>
                                            updateRescheduleTime(item.id, event.target.value)
                                          }
                                        >
                                          {sortedTimes.map((time) => (
                                            <option key={time} value={time}>
                                              {time}
                                            </option>
                                          ))}
                                        </select>
                                        {!hasAlternatives ? (
                                          <span className="text-xs text-white/40">
                                            Sem outros horários
                                          </span>
                                        ) : null}
                                        <button
                                          type="button"
                                          className="btn-outline"
                                          disabled={!canSave}
                                          onClick={() => saveReschedule(item, selectedTime)}
                                        >
                                          Salvar horário
                                        </button>
                                      </div>
                                    )}
                                  </div>
                                </div>
                              </div>
                            )
                          })}
                        </div>
                      </div>
                    )
                  })}
                </div>
              </section>
            ) : null}

            {!loading && activeTab === 'clientes' ? (
              <section className="space-y-6">
                <div className="glass-card rounded-3xl p-4 md:p-6">
                  <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
                    <div>
                      <p className="label">Clientes</p>
                      <h3 className="text-xl font-semibold">Cadastro inteligente</h3>
                    </div>
                    <div className="flex flex-wrap items-center gap-3">
                      <input
                        className="input min-w-[200px]"
                        placeholder="Buscar por nome ou telefone"
                        value={clientSearch}
                        onChange={(event) => setClientSearch(event.target.value)}
                      />
                      <button type="button" className="btn-primary" onClick={openNewClient}>
                        Nova cliente
                      </button>
                    </div>
                  </div>
                </div>

                <div className="grid gap-4 md:grid-cols-2">
                  {clientesFiltrados.map((cliente) => (
                    <div key={cliente.id} className="glass-panel rounded-3xl p-5">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <p className="text-lg font-semibold">{cliente.nome_completo}</p>
                          <p className="text-sm text-white/60">{cliente.telefone}</p>
                        </div>
                        <button
                          type="button"
                          className="btn-outline"
                          onClick={() => openEditClient(cliente)}
                        >
                          Editar
                        </button>
                      </div>
                      <div className="mt-4 flex flex-wrap gap-2">
                        <a
                        className="btn-ghost"
                        href={`https://wa.me/${cliente.telefone.replace(/\D/g, '').startsWith('55') ? '' : '55'}${cliente.telefone.replace(/\D/g, '')}`}
                        target="_blank"
                        rel="noreferrer"
                        >
                        WhatsApp
                        </a>
                        {cliente.observacoes ? (
                          <span className="text-xs text-white/50">{cliente.observacoes}</span>
                        ) : null}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            ) : null}
            {!loading && activeTab === 'servicos' ? (
              <section className="space-y-6">
                <div className="glass-card rounded-3xl p-4 md:p-6">
                  <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
                    <div>
                      <p className="label">SERVIÇOS</p>
                    </div>
                    <button type="button" className="btn-primary" onClick={openNewService}>
                      Novo serviço
                    </button>
                  </div>
                </div>

                <div className="space-y-3">
                  {servicos.map((servico) => (
                    <div key={servico.id} className="glass-panel rounded-3xl p-5">
                      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                        <div>
                          <p className="text-lg font-semibold">{servico.nome}</p>
                          <p className="text-sm text-white/60">{servico.duracao_minutos} min</p>
                        </div>
                        <div className="flex flex-wrap items-center gap-3">
                          <span
                            className={`badge ${servico.ativo
                                ? 'bg-emerald-600 text-white border border-emerald-800'
                                : 'bg-white/10 text-white/60'
                              }`}
                          >
                            {servico.ativo ? 'Ativo' : 'Inativo'}
                          </span>
                          <button
                            type="button"
                            className="btn-outline"
                            onClick={() => toggleServiceStatus(servico)}
                          >
                            {servico.ativo ? 'Desativar' : 'Ativar'}
                          </button>
                          <button
                            type="button"
                            className="btn-outline"
                            onClick={() => openEditService(servico)}
                          >
                            Editar
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            ) : null}

            {!loading && activeTab === 'faturamento' ? (
              <section className="space-y-6">
                <div className="glass-card rounded-3xl p-4 md:p-6">
                  <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
                    <div>
                      <p className="label">Faturamento</p>
                      <h3 className="text-xl font-semibold">Resumo financeiro</h3>
                    </div>
                    <div className="flex flex-wrap items-center gap-3">
                      <input
                        type="date"
                        className="input min-w-[140px]"
                        value={periodoInicio}
                        onChange={(event) => setPeriodoInicio(event.target.value)}
                      />
                      <input
                        type="date"
                        className="input min-w-[140px]"
                        value={periodoFim}
                        onChange={(event) => setPeriodoFim(event.target.value)}
                      />
                    </div>
                  </div>
                </div>

                <div className="grid gap-4 md:grid-cols-3">
                  <div className="glass-panel rounded-3xl p-5">
                    <p className="label">Receita</p>
                    <p className="mt-2 text-2xl font-semibold text-emerald-600">{CURRENCY.format(totalReceita)}</p>
                    <p className="mt-2 text-xs text-white/60">Somente atendimentos concluídos.</p>
                  </div>
                  <div className="glass-panel rounded-3xl p-5">
                    <p className="label">Atendimentos</p>
                    <p className="mt-2 text-2xl font-semibold">{faturamentoFiltrado.length}</p>
                    <p className="mt-2 text-xs text-white/60">No período selecionado.</p>
                  </div>
                  <div className="glass-panel rounded-3xl p-5">
                    <p className="label">Ticket médio</p>
                    <p className="mt-2 text-2xl font-semibold text-emerald-600">{CURRENCY.format(ticketMedio)}</p>
                    <p className="mt-2 text-xs text-white/60">Receita média por atendimento.</p>
                  </div>
                </div>

                <div className="glass-panel rounded-3xl p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-lg font-semibold">Histórico</h4>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        className={`btn-outline ${faturamentoView === 'historico' ? 'bg-white/20' : ''}`}
                        onClick={() => setFaturamentoView('historico')}
                      >
                        Histórico
                      </button>
                      <button
                        type="button"
                        className={`btn-outline ${faturamentoView === 'grafico' ? 'bg-white/20' : ''}`}
                        onClick={() => setFaturamentoView('grafico')}
                      >
                        Gráfico
                      </button>
                    </div>
                  </div>
                  {faturamentoView === 'grafico' ? (
                    <div className="mt-6">
                      <div className="mb-3 flex items-center justify-between text-xs text-white/50">
                        <span>Faturamento por dia</span>
                        <span>{CURRENCY.format(totalReceita)} no período</span>
                      </div>
                      {faturamentoPorDia.length === 0 ? (
                        <p className="py-8 text-center text-sm text-white/50">
                          Selecione um período válido para visualizar o gráfico.
                        </p>
                      ) : (
                        <div className="overflow-x-auto overscroll-x-contain pb-2">
                          <div
                            className="flex min-w-full items-end gap-2"
                            style={{ minWidth: `${Math.max(560, faturamentoPorDia.length * 34)}px`, height: '260px' }}
                          >
                            {faturamentoPorDia.map((item) => {
                              const height = maiorFaturamentoDiario
                                ? Math.max((item.value / maiorFaturamentoDiario) * 190, item.value ? 8 : 2)
                                : 2
                              return (
                                <div
                                  key={item.dateKey}
                                  className="flex h-full min-w-[26px] flex-1 flex-col items-center justify-end gap-2"
                                  title={`${item.label}: ${CURRENCY.format(item.value)}`}
                                >
                                  <span className="max-w-[70px] truncate text-[10px] text-white/60">
                                    {item.value > 0 ? CURRENCY.format(item.value) : '—'}
                                  </span>
                                  <div
                                    className="w-full rounded-t-lg bg-emerald-300/80 transition hover:bg-emerald-200"
                                    style={{ height: `${height}px` }}
                                  />
                                  <span className="text-[10px] text-white/50">{item.label}</span>
                                </div>
                              )
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="mt-4 space-y-3">
                      {faturamentoFiltrado.map((item) => {
                        const valorFat = getValorFaturamento(item)
                        const pacote = pacoteSessaoById.get(item.id)
                        return (
                          <div
                            key={item.id}
                            className="glass-card flex flex-col gap-2 rounded-2xl px-4 py-3 md:flex-row md:items-center md:justify-between"
                          >
                            <div>
                              <p className="text-sm text-white/60">
                                {formatDate(item.data_hora_inicio)} · {formatTime(item.data_hora_inicio)}
                              </p>
                              <p className="text-base font-semibold">
                                {item.cliente?.nome_completo || 'Cliente'} ·{' '}
                                {getNomesServicos(item, servicos)}
                              </p>
                              {pacote ? (
                                <p className="text-xs text-white/40">
                                  Pacote {pacote.sessao}/{pacote.totalPacote}
                                </p>
                              ) : null}
                            </div>
                            <p className={`text-base font-semibold ${valorFat > 0 ? 'text-emerald-600' : 'text-black/40'}`}>
                              {valorFat > 0 ? CURRENCY.format(valorFat) : 'Pacote'}
                            </p>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>
              </section>
            ) : null}
          </div>
        </div>
      </div>

      {drawerOpen ? (
        <div className="mobile-menu fixed inset-0 z-50 flex md:hidden">
          <div
            className="absolute inset-0 bg-slate-950/70 backdrop-blur-sm"
            onClick={() => setDrawerOpen(false)}
            role="button"
            tabIndex={0}
          />
          <div className="relative z-10 h-full w-72 max-w-full space-y-6 overflow-y-auto overscroll-contain bg-slate-950/90 p-6 backdrop-blur-2xl">
            <div className="flex items-center justify-between">
              <div>
                <p className="label">Menu</p>
                <p className="text-lg font-semibold">Agenda Manicure</p>
              </div>
              <button type="button" className="btn-ghost" onClick={() => setDrawerOpen(false)}>
                Fechar
              </button>
            </div>
            <nav className="space-y-2">
              {NAV_ITEMS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setActiveTab(item.id)
                    setDrawerOpen(false)
                  }}
                  className={`flex w-full items-center justify-between rounded-2xl px-4 py-3 text-left text-sm font-semibold transition ${activeTab === item.id
                      ? 'bg-white/20 text-white shadow-glow'
                      : 'text-white/70 hover:bg-white/10 hover:text-white'
                    }`}
                >
                  {item.label}
                </button>
              ))}
            </nav>
          </div>
        </div>
      ) : null}

      <Modal
        open={clientModalOpen}
        title={editingClient ? 'Editar cliente' : 'Nova cliente'}
        onClose={() => setClientModalOpen(false)}
        footer={
          <div className="flex w-full flex-wrap items-center justify-between gap-3">
            {editingClient ? (
              <button
                type="button"
                className="btn border border-red-300/60 text-red-200 hover:bg-red-300/10"
                onClick={deleteClient}
              >
                Excluir cliente
              </button>
            ) : (
              <span />
            )}
            <div className="flex flex-wrap items-center justify-end gap-3">
              <button type="button" className="btn-outline" onClick={() => setClientModalOpen(false)}>
                Cancelar
              </button>
              <SaveButton loading={savingClient} onClick={saveClient} />
            </div>
          </div>
        }
      >
        <div className="space-y-4">
          <div>
            <label className="label">Nome completo</label>
            <input
              className="input"
              value={clientForm.nome_completo}
              onChange={(event) =>
                setClientForm((prev) => ({ ...prev, nome_completo: event.target.value }))
              }
              placeholder="Digite o nome da cliente"
            />
          </div>
          <div>
            <label className="label">WhatsApp</label>
            <input
              className="input"
              value={clientForm.telefone}
              onChange={(event) =>
                setClientForm((prev) => ({ ...prev, telefone: event.target.value }))
              }
              placeholder="(11) 99999-9999"
            />
          </div>
          <div>
            <label className="label">Observações</label>
            <textarea
              className="input min-h-[90px]"
              value={clientForm.observacoes}
              onChange={(event) =>
                setClientForm((prev) => ({ ...prev, observacoes: event.target.value }))
              }
              placeholder="Preferências, alergias ou avisos"
            />
          </div>
        </div>
      </Modal>

      <Modal
        open={serviceModalOpen}
        title={editingService ? 'Editar serviço' : 'Novo serviço'}
        onClose={() => setServiceModalOpen(false)}
        footer={
          <>
            <button
              type="button"
              className="btn-outline"
              onClick={() => setServiceModalOpen(false)}
            >
              Cancelar
            </button>
            <SaveButton loading={savingService} onClick={saveService} />
          </>
        }
      >
        <div className="space-y-4">
          <div>
            <label className="label">Nome do serviço</label>
            <input
              className="input"
              value={serviceForm.nome}
              onChange={(event) => setServiceForm((prev) => ({ ...prev, nome: event.target.value }))}
              placeholder="Spa dos pés, esmaltação"
            />
          </div>
          <div>
            <label className="label">Duração (min)</label>
            <input
              className="input"
              value={serviceForm.duracao_minutos}
              onChange={(event) =>
                setServiceForm((prev) => ({ ...prev, duracao_minutos: event.target.value }))
              }
              placeholder="90"
            />
          </div>
        </div>
      </Modal>

      <Modal
        open={agendamentoModalOpen}
        title={editingAgendamento ? 'Editar agendamento' : 'Novo agendamento'}
        onClose={() => {
          setAgendamentoModalOpen(false)
          resetAgendamentoForm()
        }}
        footer={
          <div className="flex w-full flex-wrap items-center justify-between gap-3">
            {editingAgendamento ? (
              <button
                type="button"
                className="btn-delete"
                onClick={deleteAgendamento}
              >
                Excluir agendamento
              </button>
            ) : (
              <span />
            )}
            <div className="flex flex-wrap items-center justify-end gap-3">
              <button
                type="button"
                className="btn-outline"
                onClick={() => setAgendamentoModalOpen(false)}
              >
                Cancelar
              </button>
              <SaveButton loading={savingAgendamento} onClick={saveAgendamento} />
            </div>
          </div>
        }
      >
        <div className="space-y-4">
          <div>
            <label className="label">Cliente</label>
            <select
              className="input"
              value={agendamentoForm.cliente_id}
              onChange={(event) => updateAgendamentoField('cliente_id', event.target.value)}
            >
              <option value="">Selecione a cliente</option>
              {clientes.map((cliente) => (
                <option key={cliente.id} value={cliente.id}>
                  {cliente.nome_completo}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label">
              {agendamentoForm.servicos_extras.length > 0 ? 'Serviços' : 'Serviço'}
            </label>
            <select
              className="input"
              value={agendamentoForm.servico_id}
              onChange={(event) => updateAgendamentoField('servico_id', event.target.value)}
            >
              <option value="">Selecione o serviço</option>
              {servicosAtivos.map((servico) => (
                <option key={servico.id} value={servico.id}>
                  {servico.nome}
                </option>
              ))}
            </select>
            {agendamentoForm.servicos_extras.map((servicoId, index) => (
              <div key={index} className="mt-2 flex items-center gap-2">
                <select
                  className="input"
                  value={servicoId}
                  onChange={(event) => updateServicoExtra(index, event.target.value)}
                  aria-label={`Serviço adicional ${index + 1}`}
                >
                  <option value="">Selecione o serviço adicional</option>
                  {/* Pacote só como serviço principal: a sessão é contada pelo servico_id */}
                  {servicos
                    .filter(
                      (servico) =>
                        !servico.é_pacote && (servico.ativo || servico.id === servicoId)
                    )
                    .map((servico) => (
                      <option key={servico.id} value={servico.id}>
                        {servico.nome}
                      </option>
                    ))}
                </select>
                <button
                  type="button"
                  className="btn-outline shrink-0 px-3"
                  onClick={() => removeServicoExtra(index)}
                  aria-label={`Remover serviço adicional ${index + 1}`}
                  title="Remover serviço"
                >
                  ✕
                </button>
              </div>
            ))}
            <button type="button" className="btn-outline mt-2" onClick={addServicoExtra}>
              + Adicionar serviço
            </button>
          </div>
          <div>
            <label className="label">Valor do atendimento</label>
            <input
              className="input"
              value={agendamentoForm.valor_cobrado}
              onChange={(event) => updateAgendamentoField('valor_cobrado', event.target.value)}
              placeholder="120,00"
            />
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <label className="label">Data</label>
              <input
                type="date"
                className="input"
                value={agendamentoForm.data}
                onChange={(event) => updateAgendamentoField('data', event.target.value)}
              />
            </div>
            <div>
              <label className="label">Hora início</label>
              <input
                type="time"
                className="input"
                value={agendamentoForm.hora_inicio}
                onChange={(event) => updateAgendamentoField('hora_inicio', event.target.value)}
              />
            </div>
          </div>
          {!editingAgendamento ? (
            <div className="rounded-2xl border border-sky-300/25 bg-sky-300/10 p-4">
              <label className="flex cursor-pointer items-center gap-3 text-sm font-semibold">
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-sky-300"
                  checked={agendamentoForm.recorrente}
                  onChange={(event) => updateAgendamentoField('recorrente', event.target.checked)}
                />
                Agendamento recorrente
              </label>
              {agendamentoForm.recorrente ? (
                <div className="mt-3 grid gap-3 md:grid-cols-[minmax(0,220px)_1fr] md:items-end">
                  <div>
                    <label className="label">Repetir até</label>
                    <input
                      type="date"
                      className="input"
                      min={agendamentoForm.data}
                      value={agendamentoForm.recorrencia_ate}
                      onChange={(event) =>
                        updateAgendamentoField('recorrencia_ate', event.target.value)
                      }
                    />
                  </div>
                  <p className="text-xs leading-5 text-white/60">
                    O mesmo cliente será agendado toda semana, no mesmo dia e horário, até essa data.
                  </p>
                </div>
              ) : null}
            </div>
          ) : null}
          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <label className="label">Status</label>
              <select
                className="input"
                value={agendamentoForm.status}
                onChange={(event) => updateAgendamentoField('status', event.target.value)}
              >
                {Object.keys(STATUS_LABELS).map((status) => (
                  <option key={status} value={status}>
                    {STATUS_LABELS[status]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="label">Término estimado</label>
              <div className="input flex items-center text-white/70">
                {horarioFim || '—'}
              </div>
            </div>
          </div>
          <div>
            <label className="label">Observações</label>
            <textarea
              className="input min-h-[90px]"
              value={agendamentoForm.observacoes}
              onChange={(event) => updateAgendamentoField('observacoes', event.target.value)}
              placeholder="Detalhes adicionais"
            />
          </div>
        </div>
      </Modal>
    </div>
  )
}



