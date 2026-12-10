import { SUPPORT_EMAIL } from "./config";

export const CERTIFICATE_FORM = "https://forms.gle/XMd1sjcM2ebT5GbQ7";

export function supportReply(question: string): string | undefined {
  if (/\b(?:billing|refund|invoice|payment failed|charged twice|double charge|cancel(?:ling|ing)? (?:my |the )?(?:subscription|membership|account)|cancellation|reset (?:my |the )?password|log(?:ging)?[ -]?in (?:problem|issue)|account (?:access|issues?|problems?)|(?:can(?:not|'t)|unable to) (?:log|sign) in|broken links?|links? (?:is |are |should be )?(?:unavailable|unavaible|not working|not found)|links? [^.!?]{0,42}\b(?:do not|don['’]t)(?: (?:work|open)|(?=[.!?]|$))|(?:links?|video|download|file) (?:is broken|doesn['’]t (?:work|load|open)|won['’]t (?:work|load|open)))\b/i.test(question)) {
    return `Email ${SUPPORT_EMAIL} for help with your account, billing, cancellation, or a link that isn't working. If you're reporting a link, include the resource title or the page where you found it.`;
  }
  if (/\b(?:chat|conversation)\b/i.test(question) && /\b(?:where did it go|lost|missing|disappeared)\b/i.test(question)) {
    return `I can only see the conversation in this chat window. If you need help with a missing chat, email ${SUPPORT_EMAIL}.`;
  }
  if (/\bcertificates?\b/i.test(question)) {
    return `Request your workshop certificate using the certificate request form: ${CERTIFICATE_FORM}`;
  }
}
