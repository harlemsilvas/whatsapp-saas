const db = require("../config/database");
const Mensagem = require("../models/Mensagem");
const OutboxMessage = require("../models/OutboxMessage");
const logger = require("../utils/logger");
const { normalizeTelefoneBR } = require("../utils/phone");

function maskPhone(value) {
  if (!value) return "<missing>";
  const s = String(value);
  const last4 = s.slice(-4);
  return `***${last4}`;
}

async function enqueueOutgoingTextMessage({
  empresa,
  empresaId,
  contato,
  webhookEventId = null,
  responseText,
  originalNumber,
  useEnvWhatsApp = false,
  commandId = null,
}) {
  let sendTo = originalNumber;

  if (useEnvWhatsApp) {
    const isProd = process.env.NODE_ENV === "production";
    const meuTelefone = normalizeTelefoneBR(process.env.MEU_TELEFONE);
    if (!isProd && meuTelefone) {
      if (meuTelefone !== originalNumber) {
        logger.warn("Fallback ativo: redirecionando envio para MEU_TELEFONE", {
          originalTo: maskPhone(originalNumber),
          redirectedTo: maskPhone(meuTelefone),
        });
      }
      sendTo = meuTelefone;
    }
  }

  const client = await db.connect();
  try {
    await client.query("BEGIN");

    const outbox = await OutboxMessage.createPending(
      {
        empresaId,
        contatoId: contato.id,
        mensagemId: null,
        webhookEventId,
        commandId,
        to: sendTo,
        content: responseText,
        options: {
          useEnvWhatsApp: Boolean(useEnvWhatsApp),
        },
      },
      client,
    );

    if (!outbox?.inserted) {
      const mensagemSaida = outbox?.mensagem_id
        ? await Mensagem.findById(empresaId, outbox.mensagem_id, client)
        : null;
      await client.query("COMMIT");
      return { mensagemSaida, outbox, sendTo, duplicate: true };
    }

    const mensagemSaida = await Mensagem.create({
      empresa_id: empresaId,
      contato_id: contato.id,
      direcao: "saida",
      conteudo: responseText,
      client,
    });

    const linkedOutbox = await OutboxMessage.attachMensagem(
      outbox.id,
      mensagemSaida.id,
      client,
    );

    await client.query("COMMIT");
    return {
      mensagemSaida,
      outbox: linkedOutbox || outbox,
      sendTo,
      duplicate: false,
    };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

function sameTemplate(a, b) {
  return (
    String(a?.name || "") === String(b?.name || "") &&
    String(a?.languageCode || "") === String(b?.languageCode || "") &&
    JSON.stringify(a?.variables || []) === JSON.stringify(b?.variables || [])
  );
}

// Enfileira um template (mensagem iniciada por nos) para um contato. A chave idempotente
// (commandId) e obrigatoria. Se ja existir uma outbox com a mesma chave mas outro
// destinatario/template/variaveis, lanca erro 409 em vez de tratar como duplicata.
// Em `mensagens` grava so um rotulo (sem valores): o historico vai para o provedor de IA.
async function enqueueOutgoingTemplateMessage({
  empresaId,
  contato,
  commandId,
  to,
  template,
}) {
  if (!commandId) throw new Error("commandId e obrigatorio para templates");
  const label = `[template] ${template.name}`;

  const client = await db.connect();
  try {
    await client.query("BEGIN");

    const outbox = await OutboxMessage.createPending(
      {
        empresaId,
        contatoId: contato.id,
        mensagemId: null,
        commandId,
        to,
        content: label,
        messageType: "template",
        options: { useEnvWhatsApp: false, template },
      },
      client,
    );

    if (!outbox?.inserted) {
      await client.query("COMMIT");
      const stored = outbox?.payload_json?.template;
      if (outbox?.recipient !== to || !sameTemplate(stored, template)) {
        const error = new Error(
          "Idempotency-Key ja usada com outro destinatario ou conteudo",
        );
        error.statusCode = 409;
        // So referencia e estado (nunca destinatario nem variaveis): o cliente descobre que o envio
        // original ja foi aceito e nao insiste.
        error.outbox = { id: outbox?.id ?? null, status: outbox?.status ?? null };
        throw error;
      }
      return { outbox, duplicate: true };
    }

    const mensagemSaida = await Mensagem.create({
      empresa_id: empresaId,
      contato_id: contato.id,
      direcao: "saida",
      conteudo: label,
      client,
    });
    const linkedOutbox = await OutboxMessage.attachMensagem(
      outbox.id,
      mensagemSaida.id,
      client,
    );

    await client.query("COMMIT");
    return { outbox: linkedOutbox || outbox, mensagemSaida, duplicate: false };
  } catch (err) {
    if (!err.statusCode) await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

module.exports = {
  enqueueOutgoingTextMessage,
  enqueueOutgoingTemplateMessage,
};
