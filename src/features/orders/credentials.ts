import type { ProductFieldItem } from "../../db/schema/products";
import { validationError } from "../../libs/http-error";
import { checkLink, isLinkField } from "./link-check";

export interface CredentialValidationIssue {
  field: string;
  code: "required" | "invalid_type" | "invalid_email" | "invalid_url" | "invalid_option" | "unsupported";
  message: string;
}

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validateCredentials(
  fields: ProductFieldItem[],
  input: unknown,
): Record<string, string | number> {
  const credentials = input && typeof input === "object" && !Array.isArray(input)
    ? input as Record<string, unknown>
    : {};
  const issues: CredentialValidationIssue[] = [];
  const configuredNames = new Set(fields.map((field) => field.name));

  for (const key of Object.keys(credentials)) {
    if (!configuredNames.has(key)) {
      issues.push({ field: key, code: "unsupported", message: "This credential field is not supported" });
    }
  }

  const normalized: Record<string, string | number> = {};
  for (const field of fields) {
    const raw = credentials[field.name];
    const missing = raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "");
    if (missing) {
      if (field.required) {
        issues.push({ field: field.name, code: "required", message: `${field.label} is required` });
      }
      continue;
    }

    if (field.type === "number") {
      const value = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : Number.NaN;
      if (!Number.isFinite(value)) {
        issues.push({ field: field.name, code: "invalid_type", message: `${field.label} must be a number` });
      } else {
        normalized[field.name] = value;
      }
      continue;
    }

    if (typeof raw !== "string") {
      issues.push({ field: field.name, code: "invalid_type", message: `${field.label} must be text` });
      continue;
    }

    const value = raw.trim();
    if (field.type === "email" && !emailPattern.test(value)) {
      issues.push({ field: field.name, code: "invalid_email", message: `${field.label} must be a valid email address` });
    } else if (isLinkField(field)) {
      // A real web address (https:// added when left out); stored normalised.
      const link = checkLink(value);
      if ("message" in link) issues.push({ field: field.name, code: "invalid_url", message: link.message });
      else normalized[field.name] = link.value;
    } else if (field.type === "select" && !(field.options || []).includes(value)) {
      issues.push({ field: field.name, code: "invalid_option", message: `Select a valid ${field.label} option` });
    } else {
      normalized[field.name] = value;
    }
  }

  if (issues.length > 0) {
    throw validationError("Please correct the highlighted buyer information", issues);
  }
  return normalized;
}
