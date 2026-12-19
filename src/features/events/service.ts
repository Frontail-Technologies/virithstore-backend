import { and, asc, eq, inArray, or } from "drizzle-orm";
import { db } from "../../db/client";
import { events } from "../../db/schema/events";
import { products } from "../../db/schema/products";
import { createCrudService } from "../../handlers/crud";
import { isUuid } from "../../libs/ids";
import { isEventActive, toPublicEvent } from "./mappers";
import type { CreateEvent, UpdateEvent } from "./model";

const crud = createCrudService(events, { label: "Event", orderBy: asc(events.order) });

export const listEvents = crud.list;
export const deleteEvent = crud.remove;

export const listActiveEvents = () =>
  db.select().from(events).where(eq(events.isActive, true)).orderBy(asc(events.order));

/** Dates arrive as ISO strings over JSON; the timestamp columns need Date objects. */
const toDates = <T extends { startsAt?: string | null; endsAt?: string | null }>(input: T) => ({
  ...input,
  ...(input.startsAt !== undefined && { startsAt: input.startsAt ? new Date(input.startsAt) : null }),
  ...(input.endsAt !== undefined && { endsAt: input.endsAt ? new Date(input.endsAt) : null }),
});

export const createEvent = (input: CreateEvent) => crud.create(toDates(input));
export const updateEvent = (id: string, input: UpdateEvent) => crud.update(id, toDates(input));

/** Active events within their date window, joined with the products they promote. */
export async function listPublicEvents(now = new Date()) {
  const activeEvents = (await listActiveEvents()).filter((event) => isEventActive(event, now));
  const references = activeEvents.map((event) => event.productId).filter((value): value is string => Boolean(value));
  // An event points at its product by id or by slug. Only real UUIDs may go to the uuid column: Postgres rejects the
  // whole query (and the homepage shows no events) if a slug is compared with it.
  const ids = references.filter(isUuid);
  const slugs = references.filter((reference) => !isUuid(reference));
  const match = ids.length > 0 && slugs.length > 0
    ? or(inArray(products.id, ids), inArray(products.slug, slugs))
    : ids.length > 0
      ? inArray(products.id, ids)
      : inArray(products.slug, slugs);
  const linkedProducts =
    references.length === 0
      ? []
      : await db
          .select({ id: products.id, slug: products.slug, name: products.name, image: products.image, cost: products.cost })
          .from(products)
          .where(
            and(
              eq(products.isDeleted, false),
              eq(products.isAvailable, true),
              match,
            ),
          );

  const byReference = new Map<string, (typeof linkedProducts)[number]>();
  for (const product of linkedProducts) {
    byReference.set(product.id, product);
    byReference.set(product.slug, product);
  }

  return activeEvents
    .map((event) => toPublicEvent(event, event.productId ? byReference.get(event.productId) : undefined))
    .filter((card): card is NonNullable<typeof card> => card !== null);
}
