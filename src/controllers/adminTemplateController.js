const Empresa = require("../models/Empresa");
const Contato = require("../models/Contato");
const logger = require("../utils/logger");
const { normalizeTelefoneBR, isTelefoneE164Like } = require("../utils/phone");
const {
  enqueueOutgoingTemplateMessage,
} = require("../services/outgoingMessageService");

const TEMPLATE_NAME = /^[a-z0-9_]{1,200}$/;
const LANGUAGE = /^[a-z]{2}(_[A-Z]{2})?$/;
const MAX_VARIABLES = 10;
const MAX_VARIABLE_LENGTH = 500;
const MAX_KEY_LENGTH = 200;

function toInt(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

// A Meta recusa variaveis com quebra de linha, tab ou 4+ espacos seguidos.
function validateVariable(value) {
  if (typeof value !== "string") return "deve ser texto";
  if (!value.trim()) return "nao pode ser vazia";
  if (value.length > MAX_VARIABLE_LENGTH) return "muito longa";
  if (/[\n\r\t]/.test(value) || / {4,}/.test(value)) {
    return "nao pode ter quebra de linha, tab ou 4+ espacos seguidos";
  }
  return null;
}

/**
 * POST /api/admin/empresas/:empresaId/templates/send
 * Body: { to, template, language?, variables?: string[] }
 * Header obrigatorio: Idempotency-Key (estavel por envio logico; nunca gerada aqui).
 * 202 = aceito pelo gateway (enfileirado), NAO entregue. O estado real fica na outbox.
 */
exports.enviarTemplate = async (req, res, next) => {
  try {
    const empresaId = toInt(req.params.empresaId);
    if (!empresaId) return res.status(400).json({ error: "empresaId invalido" });

    const commandId = String(req.get?.("Idempotency-Key") || "").trim();
    if (!commandId) {
      return res.status(400).json({ error: "Idempotency-Key e obrigatoria" });
    }
    if (commandId.length > MAX_KEY_LENGTH) {
      return res.status(400).json({ error: "Idempotency-Key muito longa" });
    }

    const body = req.body || {};
    const name = String(body.template || "").trim();
    if (!TEMPLATE_NAME.test(name)) {
      return res.status(400).json({ error: "template invalido" });
    }
    const languageCode = String(
      body.language || process.env.WHATSAPP_TEMPLATE_LANG || "pt_BR",
    ).trim();
    if (!LANGUAGE.test(languageCode)) {
      return res.status(400).json({ error: "language invalido" });
    }

    const variables = body.variables === undefined ? [] : body.variables;
    if (!Array.isArray(variables) || variables.length > MAX_VARIABLES) {
      return res
        .status(400)
        .json({ error: `variables deve ser uma lista de ate ${MAX_VARIABLES} textos` });
    }
    for (let i = 0; i < variables.length; i += 1) {
      const problem = validateVariable(variables[i]);
      if (problem) {
        return res.status(400).json({ error: `variables[${i}] ${problem}` });
      }
    }

    const to = normalizeTelefoneBR(body.to);
    if (!to || !isTelefoneE164Like(to)) {
      return res.status(400).json({ error: "Telefone (to) invalido" });
    }

    const empresa = await Empresa.findById(empresaId);
    if (!empresa) return res.status(404).json({ error: "Empresa nao encontrada" });
    if (!empresa.whatsapp_token || !empresa.phone_number_id) {
      return res.status(400).json({
        error: "WhatsApp nao configurado para esta empresa",
        details: {
          whatsapp_token_configured: Boolean(empresa.whatsapp_token),
          phone_number_id_configured: Boolean(empresa.phone_number_id),
        },
      });
    }

    const contato = await Contato.findOrCreate(empresaId, to);
    if (!contato) return res.status(400).json({ error: "Telefone (to) invalido" });

    const queued = await enqueueOutgoingTemplateMessage({
      empresaId,
      contato,
      commandId,
      to,
      template: { name, languageCode, variables },
    });

    logger.info("Template enfileirado", {
      empresaId,
      outboxId: queued.outbox?.id,
      template: name,
      duplicate: queued.duplicate,
    });

    return res.status(202).json({
      outbox_id: queued.outbox?.id ?? null,
      status: queued.outbox?.status ?? null,
      duplicate: queued.duplicate,
      command_id: commandId,
    });
  } catch (err) {
    if (err?.statusCode === 409) {
      return res.status(409).json({
        error: err.message,
        outbox_id: err.outbox?.id ?? null,
        status: err.outbox?.status ?? null,
      });
    }
    return next(err);
  }
};
