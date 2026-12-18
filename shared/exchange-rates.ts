const CACHE_MS = 6 * 60 * 60 * 1000; // 6 hours
const FREEDOM_CACHE_MS = 15 * 60 * 1000; // 15 minutes (in-app bank rates change intraday)

/** Currencies quoted by Freedom Bank Kazakhstan's mobile exchange-rate API. */
export const FREEDOM_BANK_CURRENCIES: ReadonlySet<string> = new Set([
	'AED',
	'CNY',
	'EUR',
	'KGS',
	'KZT',
	'RUB',
	'TJS',
	'TRY',
	'USD',
	'UZS',
]);

export function safeParseJSON<T = unknown>(value: string | null): T | null {
	if (!value) return null;
	try {
		return JSON.parse(value) as T;
	} catch {
		return null;
	}
}

interface RatesDoc {
	date?: string;
	[base: string]: Record<string, number> | string | undefined;
}

export interface FreedomBankEntry {
	buyCode?: unknown;
	sellCode?: unknown;
	buyRate?: unknown;
	sellRate?: unknown;
}

export interface FreedomBankPayload {
	success?: unknown;
	error?: unknown;
	data?: {
		mobile?: unknown;
		non_cash?: unknown;
		cash?: unknown;
	};
}

export type FreedomBankBackendFetcher = () => Promise<string>;

function cacheKey(base: string): string {
	return `scc_rates_${base}`;
}
function cacheTimeoutKey(base: string): string {
	return `scc_rates_timeout_${base}`;
}

function readRate(doc: RatesDoc | null, base: string, quote: string): number | undefined {
	const rates = doc?.[base];
	const value = typeof rates === 'object' ? rates?.[quote] : undefined;
	return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

function cacheRates(key: string, data: RatesDoc, ttlMs = CACHE_MS): void {
	try {
		localStorage.setItem(cacheKey(key), JSON.stringify(data));
		localStorage.setItem(cacheTimeoutKey(key), String(Date.now() + ttlMs));
	} catch {
		/* localStorage may be unavailable */
	}
}

function parseFreedomNumber(raw: unknown): number {
	if (typeof raw === 'number') {
		return Number.isFinite(raw) && raw > 0 ? raw : NaN;
	}
	if (typeof raw !== 'string') return NaN;
	const compact = raw.replace(/\s+/g, '');
	const normalized = compact.includes('.') ? compact.replace(/,/g, '') : compact.replace(',', '.');
	const parsed = Number(normalized);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : NaN;
}

/**
 * Resolves how many `quoteCode` (Steam currency) units you receive per 1 `baseCode`
 * (target currency) unit when buying `quoteCode` with `baseCode` in the Freedom Bank app:
 * - `{ buyCode: baseCode, sellCode: quoteCode }`: bank buys 1 `baseCode` for `buyRate` of `quoteCode` -> `buyRate`
 * - `{ buyCode: quoteCode, sellCode: baseCode }`: bank sells 1 `quoteCode` for `sellRate` of `baseCode` -> `1 / sellRate`
 */
function resolveDirectFreedomRate(entries: unknown[], baseCode: string, quoteCode: string): number | undefined {
	for (const raw of entries) {
		if (!raw || typeof raw !== 'object') continue;
		const entry = raw as FreedomBankEntry;
		const buyCode = typeof entry.buyCode === 'string' ? entry.buyCode.trim().toUpperCase() : '';
		const sellCode = typeof entry.sellCode === 'string' ? entry.sellCode.trim().toUpperCase() : '';
		if (buyCode === baseCode && sellCode === quoteCode) {
			const buy = parseFreedomNumber(entry.buyRate);
			if (Number.isFinite(buy)) return buy;
		} else if (buyCode === quoteCode && sellCode === baseCode) {
			const sell = parseFreedomNumber(entry.sellRate);
			if (Number.isFinite(sell)) return 1 / sell;
		}
	}
	return undefined;
}

export function resolveFreedomBankRate(
	payload: FreedomBankPayload | null | undefined,
	base: string,
	quote: string,
): number | undefined {
	if (payload?.success !== true || !payload.data || typeof payload.data !== 'object') {
		return undefined;
	}
	const baseCode = base.trim().toUpperCase();
	const quoteCode = quote.trim().toUpperCase();
	if (!baseCode || !quoteCode || baseCode === quoteCode) return undefined;

	// Prefer the mobile (in-app) rate table; fall back to non_cash only if missing.
	const tables = [payload.data.mobile, payload.data.non_cash];
	for (const table of tables) {
		if (!Array.isArray(table)) continue;
		const direct = resolveDirectFreedomRate(table, baseCode, quoteCode);
		if (direct !== undefined) return direct;

		if (baseCode !== 'KZT' && quoteCode !== 'KZT') {
			const baseToKzt = resolveDirectFreedomRate(table, baseCode, 'KZT');
			const kztToQuote = resolveDirectFreedomRate(table, 'KZT', quoteCode);
			if (baseToKzt !== undefined && kztToQuote !== undefined) {
				const crossed = baseToKzt * kztToQuote;
				if (Number.isFinite(crossed) && crossed > 0) return crossed;
			}
		}
	}
	return undefined;
}

async function fetchFreedomBankPayload(backendFetcher?: FreedomBankBackendFetcher): Promise<FreedomBankPayload> {
	if (backendFetcher) {
		try {
			const raw = await backendFetcher();
			const payload = safeParseJSON<FreedomBankPayload>(raw);
			if (payload?.success === true && payload.data && typeof payload.data === 'object') {
				return payload;
			}
			const reason = typeof payload?.error === 'string' ? payload.error : 'invalid backend payload';
			console.warn('[Steam Currency Converter] Backend Freedom Bank fetch failed, trying direct fetch:', reason);
		} catch (error) {
			console.warn('[Steam Currency Converter] Backend Freedom Bank callable failed, trying direct fetch:', error);
		}
	}

	const response = await fetch('https://bankffin.kz/api/exchange-rates/getRates', {
		cache: 'no-store',
		credentials: 'omit',
	});
	if (!response.ok) throw new Error(`Freedom Bank HTTP ${response.status}`);

	const payload = (await response.json()) as FreedomBankPayload;
	if (payload?.success !== true || !payload.data || typeof payload.data !== 'object') {
		throw new Error('Invalid Freedom Bank rates response');
	}
	return payload;
}

async function fetchFreedomBankRate(
	base: string,
	quote: string,
	backendFetcher?: FreedomBankBackendFetcher,
): Promise<number> {
	const payload = await fetchFreedomBankPayload(backendFetcher);
	const rate = resolveFreedomBankRate(payload, base, quote);
	if (rate === undefined) {
		throw new Error(`No usable Freedom Bank in-app rate for ${base.toUpperCase()}/${quote.toUpperCase()}`);
	}
	return rate;
}

async function fetchRates(b: string, quote: string): Promise<number> {
	const sources = [
		`https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/${b}.json?${Math.random()}`,
		`https://latest.currency-api.pages.dev/v1/currencies/${b}.json?${Math.random()}`,
		`https://raw.githubusercontent.com/fawazahmed0/exchange-api/main/latest/currencies/${b}.json?${Math.random()}`,
	];

	let lastError: unknown = null;
	for (const url of sources) {
		try {
			const response = await fetch(url, { cache: 'no-store' });
			if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
			const data = (await response.json()) as RatesDoc;
			const value = readRate(data, b, quote);
			if (value === undefined) throw new Error(`Rate missing in ${url}`);
			cacheRates(b, data);
			return value;
		} catch (error) {
			lastError = error;
		}
	}
	throw lastError instanceof Error ? lastError : new Error('Failed to fetch rates');
}

export async function getRate(
	base: string,
	source: string,
	preferFreedomBank: boolean,
	fetchFreedomBankFromBackend?: FreedomBankBackendFetcher,
): Promise<number> {
	const b = base.toLowerCase();
	const quote = source.toLowerCase();
	const bankKey = `freedom_mobile_buy_${b}_${quote}`;
	let timeout = 0;
	let cache: RatesDoc | null = null;
	let bankTimeout = 0;
	let bankCache: RatesDoc | null = null;
	try {
		timeout = Number(localStorage.getItem(cacheTimeoutKey(b)) || 0);
		cache = safeParseJSON<RatesDoc>(localStorage.getItem(cacheKey(b)));
		bankTimeout = Number(localStorage.getItem(cacheTimeoutKey(bankKey)) || 0);
		bankCache = safeParseJSON<RatesDoc>(localStorage.getItem(cacheKey(bankKey)));
	} catch {
		/* ignore */
	}
	const rateDate = cache && typeof cache.date === 'string' ? Date.parse(cache.date) : 0;

	const now = Date.now();
	const cachedRate = readRate(cache, b, quote);
	const cachedBankRate = readRate(bankCache, b, quote);
	const currencyApi = {
		name: 'Currency API',
		cached: cachedRate,
		fresh: timeout > now && rateDate + 24 * 60 * 60 * 1000 > now,
		fetch: () => fetchRates(b, quote),
	};
	const freedomBank = {
		name: 'Freedom Bank',
		cached: cachedBankRate,
		fresh: bankTimeout > now,
		fetch: async () => {
			const value = await fetchFreedomBankRate(b, quote, fetchFreedomBankFromBackend);
			cacheRates(bankKey, { [b]: { [quote]: value } }, FREEDOM_CACHE_MS);
			return value;
		},
	};
	const providers = preferFreedomBank ? [freedomBank, currencyApi] : [currencyApi, freedomBank];

	let lastError: unknown;
	for (const provider of providers) {
		if (provider.fresh && provider.cached !== undefined) return provider.cached;
		try {
			return await provider.fetch();
		} catch (error) {
			console.warn(
				`[Steam Currency Converter] ${provider.name} rate failed for ${b.toUpperCase()}/${quote.toUpperCase()}:`,
				error,
			);
			lastError = error;
		}
	}
	const staleRate = providers[0].cached ?? providers[1].cached;
	if (staleRate !== undefined) {
		return staleRate;
	}
	throw lastError;
}
