import "server-only";

export const NO_STORE = { "Cache-Control": "no-store" };

const CODE = {
  400: "invalid_request",
  404: "not_found",
  409: "conflict",
  422: "invalid_request",
  502: "upstream_error",
  503: "not_configured",
} as const;

/** The JSON error the WordPress routes answer with. */
export function failureResponse(status: keyof typeof CODE, message: string): Response {
  return Response.json(
    { error: { code: CODE[status], message, retryable: status === 502 } },
    { status, headers: NO_STORE },
  );
}
