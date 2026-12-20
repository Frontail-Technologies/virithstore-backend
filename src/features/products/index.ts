import { Elysia } from "elysia";
import { authPlugin } from "../../plugins/auth";
import { created, ok } from "../../libs/response";
import { IdParam } from "../../handlers/params";
import { BulkDeleteProducts, CreateProduct, ProductsQuery, SlugParam, UpdateProduct } from "./model";
import {
  bulkDeleteProducts,
  createProduct,
  deleteProduct,
  getProduct,
  getProductBySlug,
  listProductOptions,
  listProducts,
  updateProduct,
} from "./service";
import { toStorefrontProduct } from "./mappers";
import type { User } from "../../db/schema/users";

/** Admins (the dashboard) get the whole product; everyone else the storefront view without supplier details. */
const forViewer = <T extends Parameters<typeof toStorefrontProduct>[0]>(user: User | null | undefined, product: T) =>
  user?.role === "admin" ? { ...product, ...toStorefrontFlags(product) } : toStorefrontProduct(product);
const toStorefrontFlags = (product: Parameters<typeof toStorefrontProduct>[0]) => {
  const { playerCheck, instantDelivery } = toStorefrontProduct(product);
  return { playerCheck, instantDelivery };
};

export const productsFeature = new Elysia({ prefix: "/products", name: "feature.products", tags: ["Products"] })
  .use(authPlugin)
  .get(
    "/",
    async ({ query, user }) => {
      const result = await listProducts(query);
      return ok(result.items.map((product) => forViewer(user, product)), "Products fetched", result.meta);
    },
    { query: ProductsQuery, optionalUser: true },
  )
  .get("/admin/options", async () => ok(await listProductOptions()), { admin: true })
  .get("/slug/:slug", async ({ params, user }) => ok(forViewer(user, await getProductBySlug(params.slug))), { params: SlugParam, optionalUser: true })
  .get("/:id", async ({ params, user }) => ok(forViewer(user, await getProduct(params.id))), { params: IdParam, optionalUser: true })
  .post("/", async ({ body }) => created(await createProduct(body), "Product created successfully"), {
    admin: true,
    body: CreateProduct,
  })
  .post("/bulk-delete", async ({ body }) => ok(await bulkDeleteProducts(body.ids), "Bulk delete completed"), {
    admin: true,
    body: BulkDeleteProducts,
  })
  .put("/:id", async ({ params, body }) => ok(await updateProduct(params.id, body), "Product updated successfully"), {
    admin: true,
    params: IdParam,
    body: UpdateProduct,
  })
  .delete("/:id", async ({ params }) => ok(await deleteProduct(params.id), "Product deleted successfully"), {
    admin: true,
    params: IdParam,
  });
