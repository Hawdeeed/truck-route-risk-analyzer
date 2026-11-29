import type { RouteAnalyzeRequest, RouteAnalyzeResponse } from "../types/routing";

const DEFAULT_API_BASE_URL = "http://127.0.0.1:8000";

export const API_BASE_URL = (
  import.meta.env.VITE_API_BASE_URL || DEFAULT_API_BASE_URL
).replace(/\/+$/, "");

export type FieldValidationErrors = Record<string, string[]>;

export class ApiError extends Error {
  readonly status: number;
  readonly errorCode?: string;
  readonly fieldErrors?: FieldValidationErrors;

  constructor(
    message: string,
    status: number,
    options?: {
      errorCode?: string;
      fieldErrors?: FieldValidationErrors;
    },
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.errorCode = options?.errorCode;
    this.fieldErrors = options?.fieldErrors;
  }
}

function parseErrorPayload(
  payload: unknown,
  status: number,
): {
  message: string;
  errorCode?: string;
  fieldErrors?: FieldValidationErrors;
} {
  if (payload && typeof payload === "object") {
    const record = payload as Record<string, unknown>;
    const errorCode =
      typeof record.error_code === "string" ? record.error_code : undefined;

    if (typeof record.detail === "string" && record.detail.trim()) {
      return { message: record.detail, errorCode };
    }

    const fieldErrors: FieldValidationErrors = {};
    const messages: string[] = [];

    for (const [key, value] of Object.entries(record)) {
      if (key === "error_code") continue;
      if (Array.isArray(value)) {
        const strErrors = value.map(String);
        fieldErrors[key] = strErrors;
        messages.push(`${key}: ${strErrors.join(", ")}`);
      } else if (typeof value === "string") {
        fieldErrors[key] = [value];
        messages.push(`${key}: ${value}`);
      }
    }

    if (messages.length > 0) {
      return {
        message: messages.join(" | "),
        errorCode,
        fieldErrors,
      };
    }
  }

  return {
    message: `Request failed with HTTP ${status}.`,
  };
}

export async function analyzeRoutes(
  payload: RouteAnalyzeRequest,
  options?: { signal?: AbortSignal },
): Promise<RouteAnalyzeResponse> {
  let response: Response;

  try {
    response = await fetch(`${API_BASE_URL}/api/routes/analyze/`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
      signal: options?.signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw error;
    }
    throw new ApiError(
      "Unable to reach the routing backend. Confirm the Django server is running.",
      0,
    );
  }

  let data: unknown = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }

  if (!response.ok) {
    const parsed = parseErrorPayload(data, response.status);
    throw new ApiError(parsed.message, response.status, {
      errorCode: parsed.errorCode,
      fieldErrors: parsed.fieldErrors,
    });
  }

  return data as RouteAnalyzeResponse;
}

export async function checkBackendHealth(
  signal?: AbortSignal,
): Promise<{ status: string }> {
  const response = await fetch(`${API_BASE_URL}/api/health/`, {
    method: "GET",
    headers: { Accept: "application/json" },
    signal,
  });

  if (!response.ok) {
    throw new ApiError(`Health check failed with HTTP ${response.status}.`, response.status);
  }

  return (await response.json()) as { status: string };
}

