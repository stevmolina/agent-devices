import { z } from "zod";

// Validate before booking and at the API boundary. DNS and redirects remain
// under the remote network's control. Use trusted test domains only.
export const simulatorUrl = z
  .url({ protocol: /^https$/, hostname: z.regexes.domain })
  .max(2048)
  .refine((value) => {
    if (!URL.canParse(value)) return false;
    const { username, password, hostname } = new URL(value);
    return (
      !username &&
      !password &&
      !/(^|\.)(localhost|local|internal|home\.arpa)$/.test(hostname)
    );
  }, "Use an HTTPS domain without credentials");
