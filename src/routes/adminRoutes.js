const router = require("express").Router();
const apiKeyAuth = require("../middlewares/apiKeyAuth");

const adminUiController = require("../controllers/adminUiController");
const conversaController = require("../controllers/adminConversaController");
const templateController = require("../controllers/adminTemplateController");

// UI (permite passar key via query param para abrir no browser)
router.get(
  "/ui",
  apiKeyAuth({ queryParamName: "key", allowUnscopedTenant: true }),
  adminUiController.adminUi,
);

// API (header x-api-key)
router.get(
  "/empresas/:empresaId/conversas",
  apiKeyAuth(),
  conversaController.listarConversas,
);

router.get(
  "/empresas/:empresaId/outbox",
  apiKeyAuth(),
  conversaController.listarOutbox,
);

router.post(
  "/empresas/:empresaId/outbox/:outboxId/retry",
  apiKeyAuth(),
  conversaController.retryOutbox,
);

router.get(
  "/empresas/:empresaId/conversas/:contatoId/mensagens",
  apiKeyAuth(),
  conversaController.listarMensagens,
);

router.get(
  "/empresas/:empresaId/conversas/:contatoId/debug",
  apiKeyAuth(),
  conversaController.debugConversa,
);

router.post(
  "/empresas/:empresaId/conversas/:contatoId/read",
  apiKeyAuth(),
  conversaController.marcarComoLida,
);

router.post(
  "/empresas/:empresaId/conversas/:contatoId/send",
  apiKeyAuth(),
  conversaController.enviarManual,
);

// Mensagem iniciada pelo sistema (template aprovado na Meta), ex.: avisos do FinControl.
router.post(
  "/empresas/:empresaId/templates/send",
  apiKeyAuth(),
  templateController.enviarTemplate,
);

router.post(
  "/empresas/:empresaId/conversas/:contatoId/assumir",
  apiKeyAuth(),
  conversaController.assumirAtendimento,
);

router.post(
  "/empresas/:empresaId/conversas/:contatoId/devolver",
  apiKeyAuth(),
  conversaController.devolverParaBot,
);

module.exports = router;
