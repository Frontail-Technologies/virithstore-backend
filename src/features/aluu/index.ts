import { Elysia, t } from "elysia";
import { authPlugin } from "../../plugins/auth";
import { rateLimiter } from "../../plugins/rate-limit";
import { ok } from "../../libs/response";
import { badRequest, httpError } from "../../libs/http-error";
import {
  AluuError,
  getAluuBalance,
  getAluuServerOptions,
  isAluuConfigured,
  listAluuGames,
  listAluuProducts,
} from "../../libs/aluu";
import { getProduct } from "../products/service";
import { CUSTOM_GAME, aluuGameCodeFor, aluuPlayerFromCredentials, checkAluuPlayerCached } from "./player";
import { handleAluuWebhook } from "./service";

const GameCodeParam = t.Object({ gameCode: t.String({ minLength: 1, maxLength: 100, pattern: "^[A-Za-z0-9_.-]+$" }) });

/** Admin calls pass Aluu's own error through as a 502 so the dashboard can show it. */
async function aluuAdmin<T>(call: () => Promise<T>) {
  if (!isAluuConfigured()) throw httpError("Aluu is not configured on the server (ALUU_API_KEY)", 503, "ALUU_NOT_CONFIGURED");
  try {
    return await call();
  } catch (error) {
    if (error instanceof AluuError) throw httpError(`Aluu: ${error.message}`, 502, "ALUU_ERROR");
    throw error;
  }
}

/** Public player-ID check, rate limited separately because Aluu's free checks are limited per day. */
const publicRoutes = new Elysia({ name: "feature.aluu.public" })
  .use(rateLimiter(20))
  .post(
    "/check-player",
    async ({ body }) => {
      const product = await getProduct(body.productId);
      // Like delykastore v2, every game top-up with a game is checked, whether Aluu or the owner delivers it.
      // "custom" is the form's Custom Game: no game to check against.
      const gameCode = product.providerGameCode?.trim();
      if (product.type !== "topup" || !gameCode || gameCode === CUSTOM_GAME) throw badRequest("This product has no player check");
      const player = aluuPlayerFromCredentials(body.credentials);
      if (!player.userid) throw badRequest("Enter your player ID first");
      if (!isAluuConfigured()) return ok({ status: "unavailable", name: null, message: "Player check is temporarily unavailable" });
      const result = await checkAluuPlayerCached(aluuGameCodeFor(gameCode), player);
      return ok({
        status: result.status,
        name: result.status === "valid" ? result.name : null,
        message: result.status === "valid" ? undefined : result.message,
      });
    },
    {
      body: t.Object({
        productId: t.String({ minLength: 1, maxLength: 255 }),
        credentials: t.Record(t.String(), t.Union([t.String({ maxLength: 200 }), t.Number()])),
      }),
    },
  );

export const aluuFeature = new Elysia({ prefix: "/integrations/aluu", name: "feature.aluu", tags: ["Integrations"] })
  .use(authPlugin)
  .use(publicRoutes)
  // Aluu's final order state. The body is read as text: the signature covers the exact bytes Aluu sent.
  .post("/webhook", async ({ body, request }) => ok(await handleAluuWebhook(String(body ?? ""), request.headers)), {
    parse: "text",
  })
  .get("/admin/status", async () => ok({ configured: isAluuConfigured() }), { admin: true })
  .get("/admin/balance", () => aluuAdmin(async () => ok(await getAluuBalance())), { admin: true })
  .get("/admin/games", () => aluuAdmin(async () => ok(await listAluuGames())), { admin: true })
  .get("/admin/games/:gameCode/products", ({ params }) => aluuAdmin(async () => ok(await listAluuProducts(params.gameCode))), {
    admin: true,
    params: GameCodeParam,
  })
  .get(
    "/admin/games/:gameCode/server-options",
    ({ params }) => aluuAdmin(async () => ok(await getAluuServerOptions(params.gameCode))),
    { admin: true, params: GameCodeParam },
  );
