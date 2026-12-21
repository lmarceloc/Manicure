-- Serviços adicionais de um agendamento (botão "+" no modal do agendamento).
-- O serviço principal continua em servico_id: é ele que define pacote/sessão e
-- o que o lembrete do n8n lê. Aqui ficam só os extras, na ordem em que foram adicionados.
ALTER TABLE public.agendamentos
  ADD COLUMN IF NOT EXISTS servicos_extras uuid[] NOT NULL DEFAULT '{}';
