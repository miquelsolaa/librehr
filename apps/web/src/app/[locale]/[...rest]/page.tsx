import { notFound } from "next/navigation";

/**
 * Any address under a locale that no other route matches. Calling
 * `notFound()` here makes Next render the localized `[locale]/not-found.tsx`
 * (with a 404 status) instead of its unstyled, untranslated default.
 */
export default function CatchAllPage() {
  notFound();
}
