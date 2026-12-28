// Envio de templates iniciados pelo sistema (ex.: avisos do FinControl). Numeros, tokens e
// nomes abaixo sao ficticios.
const SILENT_LOGGER = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };

describe("OutboxMessage.createPending (template)", () => {
  beforeEach(() => jest.resetModules());

  test("guarda so nome, idioma e variaveis do template; nunca token/phoneId", async () => {
    jest.doMock("../src/config/database", () => ({}));
    const OutboxMessage = require("../src/models/OutboxMessage");
    const query = jest.fn(async () => ({ rows: [{ id: 1, inserted: true }] }));

    await OutboxMessage.createPending(
      {
        empresaId: 1,
        contatoId: 10,
        commandId: "k1",
        to: "5511999990000",
        content: "[template] aviso",
        messageType: "template",
        options: {
          useEnvWhatsApp: false,
          token: "TOKEN-SECRETO",
          phoneId: "PHONE",
          template: { name: "aviso", languageCode: "pt_BR", variables: ["Ana", 3], extra: "x" },
        },
      },
      { query },
    );

    const params = query.mock.calls[0][1];
    expect(params[6]).toBe("template");
    expect(JSON.parse(params[9])).toEqual({
      useEnvWhatsApp: false,
      template: { name: "aviso", languageCode: "pt_BR", variables: ["Ana", "3"] },
    });
    expect(params[9]).not.toContain("TOKEN-SECRETO");
  });

  test("o payload de texto continua identico ao anterior", async () => {
    jest.doMock("../src/config/database", () => ({}));
    const OutboxMessage = require("../src/models/OutboxMessage");
    const query = jest.fn(async () => ({ rows: [{ id: 1 }] }));
    await OutboxMessage.createPending(
      { empresaId: 1, contatoId: 10, commandId: "k", to: "5511999990000", content: "oi", options: { useEnvWhatsApp: true, token: "x" } },
      { query },
    );
    expect(JSON.parse(query.mock.calls[0][1][9])).toEqual({ useEnvWhatsApp: true });
  });
});

describe("entrega de template pela outbox", () => {
  beforeEach(() => jest.resetModules());

  function setup({ empresa, sendError } = {}) {
    const item = {
      id: 5,
      empresa_id: 1,
      contato_id: 10,
      message_type: "template",
      recipient: "5511999990000",
      content: "[template] aviso_diario",
      lease_token: "lease-1",
      attempt_count: 1,
      payload_json: {
        useEnvWhatsApp: false,
        template: { name: "aviso_diario", languageCode: "pt_BR", variables: ["Ana", "3"] },
      },
    };
    const markSent = jest.fn(async () => ({}));
    const markDead = jest.fn(async () => ({}));
    const markFailed = jest.fn(async () => ({}));
    const setBotStatus = jest.fn(async () => ({}));
    const enviarMensagem = jest.fn(async () => ({}));
    const enviarTemplateMensagem = jest.fn(async () => {
      if (sendError) throw sendError;
      return { messages: [{ id: "wamid.TPL" }] };
    });
    jest.doMock("../src/models/OutboxMessage", () => ({
      listRetryable: jest.fn(async () => [item]),
      markProcessing: jest.fn(async () => item),
      markSent,
      markDead,
      markFailed,
    }));
    jest.doMock("../src/models/Empresa", () => ({
      findById: jest.fn(async () =>
        empresa === undefined
          ? { id: 1, whatsapp_token: "tok-atual", phone_number_id: "PHONE_ATUAL" }
          : empresa,
      ),
    }));
    jest.doMock("../src/models/Contato", () => ({ setBotStatus }));
    jest.doMock("../src/services/whatsappService", () => ({ enviarMensagem, enviarTemplateMensagem }));
    jest.doMock("../src/utils/logger", () => SILENT_LOGGER);
    const { processOutboxBatch } = require("../src/services/outboxService");
    return { processOutboxBatch, markSent, markDead, markFailed, setBotStatus, enviarMensagem, enviarTemplateMensagem };
  }

  test("chama enviarTemplateMensagem com a credencial atual e os parametros do corpo", async () => {
    const m = setup();
    const summary = await m.processOutboxBatch({ limit: 5 });

    expect(m.enviarMensagem).not.toHaveBeenCalled();
    expect(m.enviarTemplateMensagem).toHaveBeenCalledWith("5511999990000", "aviso_diario", {
      token: "tok-atual",
      phoneId: "PHONE_ATUAL",
      languageCode: "pt_BR",
      components: [
        { type: "body", parameters: [{ type: "text", text: "Ana" }, { type: "text", text: "3" }] },
      ],
    });
    expect(m.markSent).toHaveBeenCalledWith(5, "wamid.TPL", "lease-1");
    expect(m.setBotStatus).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ sent: 1, dead: 0 });
  });

  test("erro permanente da Meta (template inexistente) vira dead, sem fallback de reengajamento", async () => {
    const error = new Error("Request failed with status code 400");
    error.response = { status: 400, data: { error: { code: 132001, message: "Template name does not exist" } } };
    const m = setup({ sendError: error });
    const summary = await m.processOutboxBatch({ limit: 5 });

    expect(m.enviarTemplateMensagem).toHaveBeenCalledTimes(1);
    expect(m.markDead).toHaveBeenCalledTimes(1);
    expect(m.markSent).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ sent: 0, dead: 1 });
  });

  test("erro de janela 24h num template nao dispara o template de reengajamento", async () => {
    process.env.WHATSAPP_REENGAGE_TEMPLATE_NAME = "reengajamento";
    try {
      const error = new Error("Request failed with status code 400");
      error.whatsappReason = "outside_24h_window";
      error.response = { status: 400, data: { error: { code: 131047 } } };
      const m = setup({ sendError: error });
      await m.processOutboxBatch({ limit: 5 });

      expect(m.enviarTemplateMensagem).toHaveBeenCalledTimes(1);
      expect(m.enviarTemplateMensagem).not.toHaveBeenCalledWith(
        expect.anything(),
        "reengajamento",
        expect.anything(),
      );
      expect(m.markDead).toHaveBeenCalledTimes(1);
      expect(m.setBotStatus).not.toHaveBeenCalled();
    } finally {
      delete process.env.WHATSAPP_REENGAGE_TEMPLATE_NAME;
    }
  });

  test("erro transitorio (503) agenda nova tentativa", async () => {
    const error = new Error("Service Unavailable");
    error.response = { status: 503, data: {} };
    const m = setup({ sendError: error });
    await m.processOutboxBatch({ limit: 5 });
    expect(m.markFailed).toHaveBeenCalledTimes(1);
    expect(m.markDead).not.toHaveBeenCalled();
  });

  test("empresa sem credencial na entrega: dead e nunca usa o token global", async () => {
    const m = setup({ empresa: { id: 1, whatsapp_token: null, phone_number_id: null } });
    await m.processOutboxBatch({ limit: 5 });
    expect(m.enviarTemplateMensagem).not.toHaveBeenCalled();
    expect(m.markDead).toHaveBeenCalledTimes(1);
  });
});

describe("enqueueOutgoingTemplateMessage", () => {
  beforeEach(() => jest.resetModules());

  function setup({ outbox }) {
    const query = jest.fn(async () => ({ rows: [] }));
    const client = { query, release: jest.fn() };
    const createPending = jest.fn(async () => outbox);
    const attachMensagem = jest.fn(async () => ({ ...outbox, mensagem_id: 501 }));
    const create = jest.fn(async () => ({ id: 501 }));
    jest.doMock("../src/config/database", () => ({ connect: jest.fn(async () => client) }));
    jest.doMock("../src/models/OutboxMessage", () => ({ createPending, attachMensagem }));
    jest.doMock("../src/models/Mensagem", () => ({ create, findById: jest.fn() }));
    jest.doMock("../src/utils/logger", () => SILENT_LOGGER);
    return { service: require("../src/services/outgoingMessageService"), client, createPending, create };
  }

  const input = {
    empresaId: 1,
    contato: { id: 10 },
    commandId: "fincontrol:DAILY:r1:2026-12-28",
    to: "5511999990000",
    template: { name: "aviso_diario", languageCode: "pt_BR", variables: ["Ana", "R$ 1.234,56"] },
  };

  test("cria outbox e mensagem de saida com so um rotulo (sem os valores)", async () => {
    const m = setup({ outbox: { id: 1, inserted: true, status: "pending" } });
    const result = await m.service.enqueueOutgoingTemplateMessage(input);

    expect(result.duplicate).toBe(false);
    expect(m.createPending).toHaveBeenCalledWith(
      expect.objectContaining({ messageType: "template", commandId: input.commandId, to: input.to }),
      m.client,
    );
    const mensagem = m.create.mock.calls[0][0];
    expect(mensagem.conteudo).toBe("[template] aviso_diario");
    expect(JSON.stringify(mensagem)).not.toContain("1.234,56");
  });

  test("mesma chave com o mesmo conteudo e duplicata e nao cria outra mensagem", async () => {
    const m = setup({
      outbox: { id: 1, inserted: false, status: "sent", recipient: input.to, payload_json: { template: input.template } },
    });
    const result = await m.service.enqueueOutgoingTemplateMessage(input);
    expect(result.duplicate).toBe(true);
    expect(m.create).not.toHaveBeenCalled();
  });

  test.each([
    ["destinatario", { recipient: "5511988887777" }],
    ["variaveis", { payload_json: { template: { name: "aviso_diario", languageCode: "pt_BR", variables: ["Outro"] } } }],
    ["template", { payload_json: { template: { name: "outro", languageCode: "pt_BR", variables: ["Ana", "R$ 1.234,56"] } } }],
  ])("mesma chave com %s diferente da 409", async (_label, override) => {
    const stored = { id: 1, status: "sent", inserted: false, recipient: input.to, payload_json: { template: input.template }, ...override };
    const m = setup({ outbox: stored });
    const error = await m.service.enqueueOutgoingTemplateMessage(input).catch((e) => e);
    expect(error).toMatchObject({ statusCode: 409, outbox: { id: 1, status: "sent" } });
    expect(JSON.stringify(error.outbox)).not.toContain("5511");
    expect(m.create).not.toHaveBeenCalled();
  });
});

describe("adminTemplateController.enviarTemplate", () => {
  beforeEach(() => jest.resetModules());

  function setup({ empresa, enqueue } = {}) {
    const enqueueOutgoingTemplateMessage = jest.fn(
      enqueue || (async () => ({ outbox: { id: 9, status: "pending" }, duplicate: false })),
    );
    jest.doMock("../src/models/Empresa", () => ({
      findById: jest.fn(async () =>
        empresa === undefined ? { id: 1, whatsapp_token: "tok", phone_number_id: "PHONE" } : empresa,
      ),
    }));
    jest.doMock("../src/models/Contato", () => ({
      findOrCreate: jest.fn(async (_empresaId, telefone) => ({ id: 10, telefone })),
    }));
    jest.doMock("../src/services/outgoingMessageService", () => ({ enqueueOutgoingTemplateMessage }));
    jest.doMock("../src/utils/logger", () => SILENT_LOGGER);
    return { controller: require("../src/controllers/adminTemplateController"), enqueueOutgoingTemplateMessage };
  }

  function call(controller, { key = "k-1", body, params = { empresaId: "1" } } = {}) {
    const req = {
      params,
      body: body === undefined ? { to: "(11) 99999-0000", template: "aviso_diario", variables: ["Ana", "3"] } : body,
      get: jest.fn((name) => (name.toLowerCase() === "idempotency-key" ? key : undefined)),
    };
    const res = {
      statusCode: null,
      payload: null,
      status(code) { this.statusCode = code; return this; },
      json(data) { this.payload = data; return this; },
    };
    const next = jest.fn();
    return controller.enviarTemplate(req, res, next).then(() => ({ res, next }));
  }

  test("aceita (202), normaliza o telefone e repassa chave, template e variaveis", async () => {
    const m = setup();
    const { res } = await call(m.controller);
    expect(res.statusCode).toBe(202);
    expect(res.payload).toEqual({ outbox_id: 9, status: "pending", duplicate: false, command_id: "k-1" });
    expect(m.enqueueOutgoingTemplateMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        empresaId: 1,
        commandId: "k-1",
        to: "5511999990000",
        template: { name: "aviso_diario", languageCode: "pt_BR", variables: ["Ana", "3"] },
      }),
    );
  });

  test("duplicata devolve 202 com duplicate=true e o status real", async () => {
    const m = setup({ enqueue: async () => ({ outbox: { id: 9, status: "dead" }, duplicate: true }) });
    const { res } = await call(m.controller);
    expect(res.statusCode).toBe(202);
    expect(res.payload).toMatchObject({ duplicate: true, status: "dead" });
  });

  test("sem Idempotency-Key: 400 e nada enfileirado (a chave nunca e gerada aqui)", async () => {
    const m = setup();
    const { res } = await call(m.controller, { key: "" });
    expect(res.statusCode).toBe(400);
    expect(m.enqueueOutgoingTemplateMessage).not.toHaveBeenCalled();
  });

  test.each([
    ["variavel com quebra de linha", { to: "11999990000", template: "aviso", variables: ["a\nb"] }],
    ["variavel vazia", { to: "11999990000", template: "aviso", variables: ["  "] }],
    ["variavel com 4 espacos", { to: "11999990000", template: "aviso", variables: ["a    b"] }],
    ["variavel nao texto", { to: "11999990000", template: "aviso", variables: [10] }],
    ["variaveis demais", { to: "11999990000", template: "aviso", variables: Array(11).fill("x") }],
    ["nome de template invalido", { to: "11999990000", template: "Aviso Diario!", variables: [] }],
    ["idioma invalido", { to: "11999990000", template: "aviso", language: "portugues" }],
    ["telefone invalido", { to: "123", template: "aviso" }],
  ])("400 para %s", async (_label, body) => {
    const m = setup();
    const { res } = await call(m.controller, { body });
    expect(res.statusCode).toBe(400);
    expect(m.enqueueOutgoingTemplateMessage).not.toHaveBeenCalled();
  });

  test("empresa sem token/phone_number_id: 400; empresa inexistente: 404", async () => {
    const semToken = setup({ empresa: { id: 1, whatsapp_token: null, phone_number_id: null } });
    expect((await call(semToken.controller)).res.statusCode).toBe(400);
    expect(semToken.enqueueOutgoingTemplateMessage).not.toHaveBeenCalled();

    jest.resetModules();
    const inexistente = setup({ empresa: null });
    expect((await call(inexistente.controller)).res.statusCode).toBe(404);
  });

  test("chave reutilizada com outro conteudo: 409 com outbox_id e status, sem dados do envio", async () => {
    const m = setup({
      enqueue: async () => {
        const e = new Error("conflito");
        e.statusCode = 409;
        e.outbox = { id: 9, status: "sent" };
        throw e;
      },
    });
    const { res } = await call(m.controller);
    expect(res.statusCode).toBe(409);
    expect(res.payload).toEqual({ error: "conflito", outbox_id: 9, status: "sent" });
  });
});

describe("rota POST /empresas/:empresaId/templates/send", () => {
  beforeEach(() => jest.resetModules());

  test("passa pelo apiKeyAuth (escopo por empresa e permissao write) antes do controller", () => {
    const guard = jest.fn();
    jest.doMock("../src/middlewares/apiKeyAuth", () => jest.fn(() => guard));
    jest.doMock("../src/controllers/adminUiController", () => ({ adminUi: jest.fn() }));
    jest.doMock("../src/controllers/adminConversaController", () => new Proxy({}, { get: () => jest.fn() }));
    const enviarTemplate = jest.fn();
    jest.doMock("../src/controllers/adminTemplateController", () => ({ enviarTemplate }));

    const router = require("../src/routes/adminRoutes");
    const layer = router.stack.find(
      (l) => l.route && l.route.path === "/empresas/:empresaId/templates/send" && l.route.methods.post,
    );
    expect(layer).toBeDefined();
    expect(layer.route.stack.map((s) => s.handle)).toEqual([guard, enviarTemplate]);
  });
});
