import type { AgencySettings } from "@/domain/settings/settings";

export const PROVIDER_LABEL: Record<AgencySettings["email"]["provider"], string> = {
  smtp: "SMTP server",
  microsoft365: "Microsoft 365",
  postmark: "Postmark",
  ses: "Amazon SES",
  sendgrid: "SendGrid",
  mailgun: "Mailgun",
};
