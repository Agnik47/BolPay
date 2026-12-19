/**
 * On the owner line the only decisions are about advance requests, but a phone transcript may leave the word out or mishear it
 * ("approve the payment request", "approve the waiting report"). When the owner asks to approve or reject without saying "advance", say so
 * in the text the planner reads, so it picks the advance action instead of drifting to something else. This only changes how the request is
 * understood: the exact worker and amount are still read back, and nothing happens without the owner's yes.
 */
export function forOwnerLine(text: string): string {
  const decides = /\b(approve|approved|accept|reject|decline|deny)\b|अप्रूव|मंज़ूर|मंजूर|नामंज़ूर|नामंजूर|रिजेक्ट|মঞ্জুর|অনুমোদন|প্রত্যাখ্যান|नाकारा|मंजुरी/i.test(text);
  const mentionsAdvance = /advance|एडवांस|अग्रिम|अ‍ॅडव्हान्स|ॲडव्हान्स|অ্যাডভান্স|অগ্রিম/i.test(text);
  return decides && !mentionsAdvance ? `${text} (emergency advance request)` : text;
}
