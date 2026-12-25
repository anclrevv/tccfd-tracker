/** Fixed codes only. Undici places TLS, DNS and connection details on cause. */
export function networkErrorKind(error: unknown): string {
  let current = error;
  for (let depth = 0; depth < 4 && current && typeof current === "object"; depth++) {
    if ("name" in current && current.name === "TimeoutError") return "TIMEOUT";
    const code = "code" in current ? current.code : undefined;
    switch (code) {
      case "CERT_HAS_EXPIRED": return "TLS_CERT_EXPIRED";
      case "CERT_NOT_YET_VALID": return "TLS_CERT_NOT_YET_VALID";
      case "ERR_TLS_CERT_ALTNAME_INVALID": return "TLS_HOSTNAME";
      case "UNABLE_TO_VERIFY_LEAF_SIGNATURE":
      case "UNABLE_TO_GET_ISSUER_CERT_LOCALLY":
      case "SELF_SIGNED_CERT_IN_CHAIN": return "TLS_CHAIN";
      case "ENOTFOUND":
      case "EAI_AGAIN": return "DNS";
      case "UND_ERR_CONNECT_TIMEOUT": return "CONNECT_TIMEOUT";
      case "ETIMEDOUT": return "TIMEOUT";
      case "ECONNREFUSED": return "CONNECTION_REFUSED";
      case "ECONNRESET": return "CONNECTION_RESET";
    }
    current = "cause" in current ? current.cause : undefined;
  }
  return "NETWORK";
}
