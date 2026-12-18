import { ProviderContext, SettingsField } from "../types";

export const DOMAIN_MODE_KEY = "domainMode";
export const PREFERRED_DOMAIN_KEY = "preferredDomain";
export const ACTIVE_DOMAIN_KEY = "activeDomain";
// Internal marker recording which preferredDomain was active when activeDomain
// was learned, so a new user preference is never hidden by an older failover.
export const ACTIVE_DOMAIN_PREF_KEY = "activeDomainPreferred";

export const PRIMARY_DOMAIN = "https://allporncomic.com";
export const FALLBACK_DOMAIN = "https://allporncomics.co";

export const ALLPORNCOMIC_HOSTS = new Set([
  "allporncomic.com",
  "www.allporncomic.com",
  "allporncomics.co",
  "www.allporncomics.co",
]);

/** Convert a hostname or URL into one of the two supported AllPornComic origins. */
export function normalizeDomainBase(value?: string | null): string | undefined {
  const raw = (value || "").trim();
  if (!raw) return undefined;
  let host = "";
  try {
    const candidate = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    host = new URL(candidate).hostname.toLowerCase();
  } catch {
    return undefined;
  }
  if (!ALLPORNCOMIC_HOSTS.has(host)) return undefined;
  return host.includes("allporncomics.co")
    ? FALLBACK_DOMAIN
    : PRIMARY_DOMAIN;
}

export function isFallbackHost(hostname: string): boolean {
  return (hostname || "").toLowerCase().includes("allporncomics.co");
}

// The two domains run the same Madara theme with different permalink bases.
// Taxonomies also use slightly different slugs for a few genres.
const COM_TO_CO_SLUG: Record<string, string> = {
  inceste: "incest",
  familya: "family",
  "hentai-manga": "hentai",
};

const CO_TO_COM_SLUG: Record<string, string> = {
  incest: "inceste",
  family: "familya",
  hentai: "hentai-manga",
};

function mapSlug(
  slug: string,
  aliases: Record<string, string>,
): string {
  return aliases[slug.toLowerCase()] || slug;
}

function stripOrderBy(search: string): { orderBy?: string; rest: string } {
  const params = new URLSearchParams(search || "");
  const orderBy = params.get("m_orderby") || undefined;
  params.delete("m_orderby");
  const rest = params.toString();
  return { orderBy, rest: rest ? `?${rest}` : "" };
}

function withQuery(path: string, query: string): string {
  if (!query) return path;
  if (query.startsWith("?")) {
    const base = path.replace(/\/+$/, "");
    return `${base}/${query}`;
  }
  return query.startsWith("&") ? `${path}${query}` : `${path}?${query}`;
}

/** Translate a `.com` permalink path to the `.co` mirror's permalink scheme. */
function comPathToCo(pathname: string, search: string): string {
  const clean = pathname || "/";
  const { orderBy, rest } = stripOrderBy(search);

  const listPage = clean.match(/^\/porncomic\/(?:page\/(\d+)\/?)?$/i);
  if (listPage) {
    const page = listPage[1] ? Number(listPage[1]) : 1;
    let basePath = "/latest/";
    if (orderBy === "views") basePath = "/popular-comics/";
    else if (orderBy === "rating") basePath = "/trending/";
    return withQuery(
      page > 1 ? `${basePath}page/${page}/` : basePath,
      rest,
    );
  }

  const detail = clean.match(/^\/porncomic\/(.+)$/i);
  if (detail) {
    return `/manga/${detail[1]}${search || ""}`;
  }

  const genre = clean.match(/^\/porncomic-(?:genre|category)\/([^/]+)(\/.*)?$/i);
  if (genre) {
    return `/comic-genre/${mapSlug(genre[1], COM_TO_CO_SLUG)}${genre[2] || "/"}${search || ""}`;
  }

  const tag = clean.match(/^\/porncomic-tag\/(.+)$/i);
  if (tag) {
    return `/comic-tag/${tag[1]}${search || ""}`;
  }

  return `${clean}${search || ""}`;
}

/** Translate a `.co` permalink path to the `.com` site's permalink scheme. */
function coPathToCom(pathname: string, search: string): string {
  const clean = pathname || "/";
  const { orderBy, rest } = stripOrderBy(search);

  const detail = clean.match(/^\/manga\/(.+)$/i);
  if (detail) {
    return `/porncomic/${detail[1]}${search || ""}`;
  }

  const genre = clean.match(/^\/comic-genre\/([^/]+)(\/.*)?$/i);
  if (genre) {
    return `/porncomic-genre/${mapSlug(genre[1], CO_TO_COM_SLUG)}${genre[2] || "/"}${search || ""}`;
  }

  const tag = clean.match(/^\/comic-tag\/(.+)$/i);
  if (tag) {
    return `/porncomic-tag/${tag[1]}${search || ""}`;
  }

  const sortedList = clean.match(
    /^\/(latest|popular-comics|trending|comics-home)(?:\/page\/(\d+))?\/?$/i,
  );
  if (sortedList) {
    const section = sortedList[1].toLowerCase();
    const page = sortedList[2] ? Number(sortedList[2]) : 1;
    let mappedOrder = orderBy || "latest";
    if (section === "popular-comics") mappedOrder = orderBy || "views";
    else if (section === "trending") mappedOrder = orderBy || "rating";
    const pagePath =
      page > 1 ? `/porncomic/page/${page}/` : "/porncomic/";
    const extra = rest ? `&${rest.slice(1)}` : "";
    return `${pagePath}?m_orderby=${encodeURIComponent(mappedOrder)}${extra}`;
  }

  return `${clean}${search || ""}`;
}

/**
 * Rewrite an AllPornComic link to the chosen origin, translating permalink
 * prefixes when switching between allporncomic.com and allporncomics.co.
 */
export function rewriteAllPornComicUrl(
  rawUrl: string,
  baseUrl: string,
): string {
  const raw = (rawUrl || "").trim();
  if (!raw) return "";
  if (raw.startsWith("//")) return `https:${raw}`;
  if (/^https?:\/\//i.test(raw)) {
    // handled below
  }
  const fallbackBase = baseUrl || PRIMARY_DOMAIN;
  let parsed: URL;
  try {
    parsed = new URL(raw, fallbackBase.endsWith("/") ? fallbackBase : `${fallbackBase}/`);
  } catch {
    return raw;
  }
  const host = parsed.hostname.toLowerCase();
  if (!ALLPORNCOMIC_HOSTS.has(host)) return parsed.toString();

  let target: URL;
  try {
    target = new URL(baseUrl || PRIMARY_DOMAIN);
  } catch {
    return parsed.toString();
  }
  const targetHost = target.hostname.toLowerCase();
  if (host !== targetHost) {
    const sourceIsCo = isFallbackHost(host);
    const targetIsCo = isFallbackHost(targetHost);
    if (sourceIsCo !== targetIsCo) {
      const translated = sourceIsCo
        ? coPathToCom(parsed.pathname, parsed.search)
        : comPathToCo(parsed.pathname, parsed.search);
      const suffix = parsed.hash || "";
      return `${target.origin}${translated}${suffix}`;
    }
  }
  return `${target.origin}${parsed.pathname}${parsed.search}${parsed.hash}`;
}

export interface DomainPlan {
  mode: "auto" | "manual";
  primary: string;
  candidates: string[];
  explicitPreferred?: string;
  persistedActive?: string;
}

/**
 * Resolve which domain(s) a request may use.
 * - Manual mode only uses the selected preferred domain.
 * - Auto mode tries an explicitly saved preferredDomain first, otherwise the
 *   persisted activeDomain from a previous successful failover, otherwise
 *   allporncomic.com, then falls back to the other domain.
 */
export async function resolveDomainPlan(
  providerContext: ProviderContext,
): Promise<DomainPlan> {
  const kv = providerContext?.kvStore;
  const rawMode = kv ? await kv.get<string>(DOMAIN_MODE_KEY) : undefined;
  const mode = rawMode === "manual" ? "manual" : "auto";
  const explicitPreferred = normalizeDomainBase(
    kv ? await kv.get<string>(PREFERRED_DOMAIN_KEY) : undefined,
  );
  const persistedActive = normalizeDomainBase(
    kv ? await kv.get<string>(ACTIVE_DOMAIN_KEY) : undefined,
  );
  const persistedActivePref = kv
    ? await kv.get<string>(ACTIVE_DOMAIN_PREF_KEY)
    : undefined;
  const selected = explicitPreferred || PRIMARY_DOMAIN;

  if (mode === "manual") {
    return {
      mode,
      primary: selected,
      candidates: [selected],
      explicitPreferred,
      persistedActive,
    };
  }

  // Prefer the domain that last worked, but only while the user's preferred
  // domain has not changed since that domain was learned. A fresh explicit
  // preference always takes effect immediately.
  const currentPref = explicitPreferred || "";
  const preferredAtSave =
    persistedActivePref === undefined ? currentPref : persistedActivePref;
  let primary = explicitPreferred || PRIMARY_DOMAIN;
  if (persistedActive && preferredAtSave === currentPref) {
    primary = persistedActive;
  }
  const alternate =
    primary === PRIMARY_DOMAIN ? FALLBACK_DOMAIN : PRIMARY_DOMAIN;
  return {
    mode,
    primary,
    candidates: [primary, alternate],
    explicitPreferred,
    persistedActive,
  };
}

export async function getSettingsSchema(_params?: {
  providerContext?: ProviderContext;
}): Promise<SettingsField[]> {
  return [
    {
      key: DOMAIN_MODE_KEY,
      type: "select",
      label: "Domain mode",
      description:
        "Automatic tries your preferred domain first and switches to the other domain when it fails. Manual uses only the selected domain.",
      options: [
        { label: "Automatic failover (Recommended)", value: "auto" },
        { label: "Manual domain only", value: "manual" },
      ],
      defaultValue: "auto",
    },
    {
      key: PREFERRED_DOMAIN_KEY,
      type: "select",
      label: "Preferred domain",
      description:
        "Domain used in manual mode, and the first domain tried in automatic mode.",
      options: [
        { label: "allporncomic.com (default)", value: "allporncomic.com" },
        { label: "allporncomics.co (mirror)", value: "allporncomics.co" },
      ],
      defaultValue: "allporncomic.com",
    },
  ];
}
