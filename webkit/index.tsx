/**
 * Steam Currency Converter — webkit module.
 *
 * Runs on store.steampowered.com and steamcommunity.com (the same pages the
 * in-game overlay loads). Millennium injects it with Page.setBypassCSP, so it
 * also works where the store serves a stricter Content-Security-Policy — e.g.
 * the China-region CSP that blocks external <script> tags.
 *
 * Only DOM APIs + textContent are used to render the hint — no innerHTML,
 * no eval, no remote code. Network access is limited to the public
 * exchange-rate JSON endpoints in fetchRates(). The target currency is read
 * from the plugin settings via the lua backend.
 */
import { callable } from '@steambrew/webkit';
import { getRate, safeParseJSON } from '../shared/exchange-rates';
import { tokenToNumber } from '../shared/price-number';
import { STEAM_CURRENCIES, findCurrencyById } from '../shared/steam-currencies';
import {
	MARKET_STYLES,
	createMarketController,
	detectCurrencyFromPageDom,
	extractMarketPrice,
	isCommunityMarketPage,
	type MarketContext,
	type MarketController,
} from './market';

const getSettings = callable<[], string>('get_settings');
const setWalletCurrency = callable<[{ currency: string }], string>('set_wallet_currency');

// Distinctive currency signs for the "this text is a price" heuristic.
// Only multi-char / unique signs, to avoid matching ordinary text.
const SIGN_TO_CURRENCY: Record<string, string> = {
	'ARS$': 'ARS',
	'Mex$': 'MXN',
	'CDN$': 'CAD',
	'COL$': 'COP',
	'CLP$': 'CLP',
	'NT$': 'TWD',
	'HK$': 'HKD',
	'NZ$': 'NZD',
	'S$': 'SGD',
	'A$': 'AUD',
	'R$': 'BRL',
	'$U': 'UYU',
	'RM': 'MYR',
	'Rp': 'IDR',
	'CHF': 'CHF',
	'zł': 'PLN',
	'₸': 'KZT',
	'TL': 'TRY',
	'₺': 'TRY',
	'€': 'EUR',
	'£': 'GBP',
	'₴': 'UAH',
	'₹': 'INR',
	'₪': 'ILS',
	'₩': 'KRW',
	'฿': 'THB',
	'₫': 'VND',
	'₱': 'PHP',
	'₡': 'CRC',
	'¥': 'CNY',
	'$': 'USD',
};

const SELECTORS = [
	'#header_wallet_balance',
	'div[class*=StoreSalePriceBox]',
	'.game_purchase_price',
	'.game_area_purchase_game_dropdown_menu_item_text',
	'.discount_final_price',
	'.discount_final_price > div:not([class])',
	'.search_price',
	'.price',
	'.match_subtitle',
	'.match_price',
	'.game_area_dlc_price',
	'.savings.bundle_savings',
	'.wallet_column',
	'.wht_total',
	'.normal_price',
	'.sale_price',
	'.StoreSalePriceWidgetContainer:not(.Discounted) div',
	'.StoreSalePriceWidgetContainer.Discounted div:nth-child(2) > div:nth-child(2)',
	'#marketWalletBalanceAmount',
	'.market_commodity_order_summary > span:nth-child(2)',
	'.market_commodity_orders_table tr > td:first-child',
	'.market_listing_price_with_fee',
	'.market_activity_price',
	'.item_market_actions > div > div:nth-child(2)',
	// Inventory item panel (legacy layout)
	'.item_market_actions > div',
	'.market_commodity_orders_header_promote',
	// Cart / checkout
	'.cart_area_summary_final_price',
	'#cart_estimated_total',
	'#cart_total_wrapper',
	'#total_original',
	'#total_after_discounts',
	'#gift_or_wallet_new_total',
	'#accountBalanceAmount',
	'#review_subtotal_value',
	'#review_total_value',
	'#payment_method_review_provider_total',
	'#payment_method_review_steam_account_total',
	'.checkout_content .price',
	'#cart_item_list .price',
	'div[class*=EstimatedTotal]',
	'div[class*=SubtotalRow] > div:last-child',
	'div[class*=CheckoutSummary] div[class*=Price]',
]
	.map((x) => `${x}:not([data-scc-done="1"])`)
	.join(', ');

const EXTRA_SCAN_PATHS = ['/cart', '/checkout'];

let sourceCurrency: string | null = null;
let sourceCurrencySign: string | null = null;
let backendWalletCurrency: string | null = null;
let targetCurrency = 'RUB';
let preferFreedomBank = false;
let rate: number | null = null; // 1 source unit = `rate` target units
let observerStarted = false;
let injectScheduled = false;
let marketController: MarketController | null = null;
let triggerRefresh: (() => void) | null = null;

function currentMarketContext(): MarketContext | null {
	if (!sourceCurrency || rate == null || sourceCurrency === targetCurrency) return null;
	return {
		sourceCurrency,
		sourceCurrencySign,
		targetCurrency,
		rate,
		formatTarget,
	};
}

function log(...args: unknown[]): void {
	console.log('[Steam Currency Converter]', ...args);
}

function makeSpan(className: string, text: string): HTMLSpanElement {
	const span = document.createElement('span');
	span.className = className;
	span.textContent = text;
	return span;
}

function addStyles(): void {
	if (document.getElementById('scc-style')) return;
	const style = document.createElement('style');
	style.id = 'scc-style';
	style.textContent = `
		.scc-hint {
			margin-left: 6px;
			white-space: nowrap;
			opacity: 0.85;
			font-size: 90%;
			font-weight: normal;
		}
		.discount_block .scc-hint,
		[class*=StoreSalePriceWidgetContainer] .scc-hint { display: inline-block; }
		/* narrow instant-search dropdown: put the hint on its own line */
		.match_price .scc-hint,
		[id^=searchSuggestions] .scc-hint { display: block; margin-left: 0; }
		.tab_item_discount { width: 190px !important; }
		.home_marketing_message.small .discount_block { height: auto !important; }
		.curator #RecommendationsRows .store_capsule.price_inline .discount_block { min-width: 220px !important; }
		.apphub_StorePrice:has(.scc-hint) {
			display: inline-flex !important;
			align-items: center;
			width: auto !important;
			min-width: 100px;
			height: 28px !important;
			padding-right: 8px;
			white-space: nowrap !important;
		}
		.apphub_StorePrice:has(.scc-hint) .discount_pct,
		.apphub_StorePrice:has(.scc-hint) .discount_prices {
			position: static !important;
			width: auto !important;
			height: auto !important;
		}
		.apphub_StorePrice:has(.scc-hint) .discount_pct {
			display: inline-flex;
			align-items: center;
			justify-content: center;
			height: 100% !important;
			padding: 0 6px;
			margin-right: 8px;
		}
		.apphub_StorePrice:has(.scc-hint) .discount_original_price,
		.apphub_StorePrice:has(.scc-hint) .discount_final_price {
			white-space: nowrap !important;
		}
		${MARKET_STYLES}
	`;
	document.head.appendChild(style);
}

function detectCurrencyFromMeta(): { abbr: string; sign: string | null } | null {
	const meta = document.querySelector('meta[itemprop="priceCurrency"]') as HTMLMetaElement | null;
	if (meta && meta.content) {
		const abbr = String(meta.content).trim().toUpperCase();
		if (abbr.length === 3) {
			const match = STEAM_CURRENCIES.find((c) => c.abbr === abbr);
			return { abbr, sign: match ? match.symbol : null };
		}
	}
	return null;
}

function detectCurrencyFromWallet(): { abbr: string; sign: string } | null {
	try {
		const w = window as unknown as { g_rgWalletInfo?: { wallet_currency?: number | string } };
		const cur = w.g_rgWalletInfo?.wallet_currency;
		if (cur != null) {
			const currency = findCurrencyById(Number(cur));
			if (currency) return { abbr: currency.abbr, sign: currency.symbol };
		}
	} catch (error) {
		log('wallet detect failed', error);
	}
	return null;
}

const SOURCE_CACHE_KEY = 'scc_source_currency';

/** Per-account cache key when g_steamID is exposed (it usually is, even where
 *  g_rgWalletInfo isn't). Never borrow another account's cached currency
 *  when this page exposes an account ID. */
function accountCacheKey(): string | null {
	try {
		const id = (window as unknown as { g_steamID?: unknown }).g_steamID;
		if (typeof id === 'string' && /^\d{5,}$/.test(id)) return `${SOURCE_CACHE_KEY}_${id}`;
	} catch {
		/* ignore */
	}
	return null;
}

/** Last currency detected from an authoritative source, reused on pages that
 *  expose neither the wallet id nor the priceCurrency meta (e.g. /search). */
function detectCurrencyFromCache(): { abbr: string; sign: string | null } | null {
	try {
		const abbr = (localStorage.getItem(accountCacheKey() ?? SOURCE_CACHE_KEY) ?? '').toUpperCase();
		const match = STEAM_CURRENCIES.find((c) => c.abbr === abbr);
		if (match) return { abbr: match.abbr, sign: match.symbol };
	} catch {
		/* ignore */
	}
	return null;
}

function detectCurrencyFromBackend(): { abbr: string; sign: string | null } | null {
	if (!backendWalletCurrency) return null;
	const match = STEAM_CURRENCIES.find((c) => c.abbr === backendWalletCurrency);
	return match ? { abbr: match.abbr, sign: match.symbol } : null;
}

function syncDetectedCurrency(abbr: string): void {
	if (backendWalletCurrency !== abbr) {
		backendWalletCurrency = abbr;
		void setWalletCurrency({ currency: abbr }).catch(() => {
			/* non-fatal */
		});
	}
	try {
		const keyed = accountCacheKey();
		if (keyed) localStorage.setItem(keyed, abbr);
		localStorage.setItem(SOURCE_CACHE_KEY, abbr);
	} catch {
		/* ignore */
	}
}

// Source currency is taken from authoritative sources in priority order:
// live page wallet id, unambiguous live on-page prices (storefront / Beta Market /
// Checkout), priceCurrency meta, the Steam client wallet currency synced through
// the Lua backend, or per-account localStorage cache.
function detectCurrentCurrency(
	wallet = detectCurrencyFromWallet(),
	domCurrency = !wallet ? detectCurrencyFromPageDom() : null,
): { abbr: string; sign: string | null } | null {
	// The storefront homepage can expose regional metadata before the wallet loads,
	// so skip priceCurrency meta on '/' but still trust live wallet / live DOM prices.
	const live = wallet || domCurrency || (location.pathname === '/' ? null : detectCurrencyFromMeta());
	if (live) {
		syncDetectedCurrency(live.abbr);
		return live;
	}
	const fallback = detectCurrencyFromBackend() || detectCurrencyFromCache();
	if (fallback) {
		try {
			const keyed = accountCacheKey();
			if (keyed) localStorage.setItem(keyed, fallback.abbr);
			localStorage.setItem(SOURCE_CACHE_KEY, fallback.abbr);
		} catch {
			/* ignore */
		}
	}
	return fallback;
}

function formatTarget(value: number, precise = false): string {
	if (precise && value > 0 && value < 100) {
		try {
			const officialDigits =
				new Intl.NumberFormat(undefined, {
					style: 'currency',
					currency: targetCurrency,
				}).resolvedOptions().maximumFractionDigits ?? 2;
			if (officialDigits > 0) {
				const scale = 10 ** officialDigits;
				const rounded = Math.ceil(value * scale) / scale;
				return new Intl.NumberFormat(undefined, {
					style: 'currency',
					currency: targetCurrency,
					minimumFractionDigits: rounded < 10 ? officialDigits : 0,
					maximumFractionDigits: officialDigits,
				}).format(rounded);
			}
		} catch {
			/* fall through to default formatter */
		}
	}

	const rounded = Math.ceil(value);
	try {
		return new Intl.NumberFormat(undefined, {
			style: 'currency',
			currency: targetCurrency,
			maximumFractionDigits: 0,
		}).format(rounded);
	} catch {
		return `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(rounded)} ${targetCurrency}`;
	}
}

const SHARED_SIGNS: Record<string, string[]> = {
	'¥': ['CNY', 'JPY'],
	'kr': ['NOK', 'SEK'],
};

function textHasConflictingCurrencySign(text: string): boolean {
	if (!sourceCurrency || !text) return false;
	for (const [sign, abbr] of Object.entries(SIGN_TO_CURRENCY)) {
		const isWordSign = /^[A-Za-z]+$/.test(sign);
		const matched = isWordSign
			? new RegExp(`(?:^|[^A-Za-z])${sign}(?:$|[^A-Za-z])`).test(text)
			: text.includes(sign);
		if (!matched) continue;
		// Multi-char dollar variants (CDN$, HK$, etc.) appear before '$' in SIGN_TO_CURRENCY.
		if (sign === '$' && Object.keys(SIGN_TO_CURRENCY).some((s) => s.length > 1 && s.endsWith('$') && text.includes(s))) {
			continue;
		}
		if (abbr === sourceCurrency) return false;
		if (SHARED_SIGNS[sign]?.includes(sourceCurrency)) return false;
		return true;
	}
	return false;
}

function textContainsSupportedCurrency(text: string): boolean {
	if (!text) return false;
	if (sourceCurrencySign && text.includes(sourceCurrencySign)) return !textHasConflictingCurrencySign(text);
	if (textHasConflictingCurrencySign(text)) return false;
	return Object.keys(SIGN_TO_CURRENCY).some((sign) => text.includes(sign));
}

function alreadyConverted(element: Element): boolean {
	const text = (element as HTMLElement).innerText || element.textContent || '';
	return element.getAttribute('data-scc-done') === '1' || text.includes('≈');
}

function isStruck(el: Element): boolean {
	try {
		return window.getComputedStyle(el).textDecorationLine.includes('line-through');
	} catch {
		return false;
	}
}

function shouldSkip(element: Element): boolean {
	if (!(element instanceof HTMLElement)) return true;
	if (alreadyConverted(element)) return true;
	// A parent or child was already converted (covers MutationObserver re-runs).
	if (element.parentElement?.closest('[data-scc-done="1"]')) return true;
	if (element.querySelector('[data-scc-done="1"]')) return true;

	const classList = String(element.className || '');
	if (classList.includes('discount_original_price')) return true;
	if (classList.includes('es-regprice') || classList.includes('es-converted')) return true;
	if (classList.includes('your_price_label')) return true;
	if (classList.includes('spotlight_body') || classList.includes('similar_grid_price')) return true;
	if (classList.includes('market_table_value')) return true;

	// Struck-through text is the pre-discount original price — skip it
	// (covers React widgets where the class is hashed).
	if (isStruck(element) || (element.parentElement && isStruck(element.parentElement))) return true;

	const ownText = element.innerText || element.textContent || '';

	// Has a currency sign in its own text — convert it.
	if (textContainsSupportedCurrency(ownText)) return false;

	// No currency sign of its own: only convert when it's a bare price number
	// (a discount block puts the final price in its own symbol-less node) and a
	// parent shows the currency. Labels like "Sold in 24h: 196" are skipped.
	const bare = ownText.trim();
	const looksBarePrice = bare.length > 0 && bare.length <= 16 && !/[^\d.,\s  ]/.test(bare);
	const parentText = element.parentElement
		? element.parentElement.innerText || element.parentElement.textContent || ''
		: '';
	return !(looksBarePrice && textContainsSupportedCurrency(parentText));
}

// Format-agnostic number parse: handles "1,234.56" (US/UK), "1.234,56" (EU)
// and "1 199" (no decimals). The last separator by position is the decimal
// one, if it is followed by 1-2 digits.
// Sanity cap against concatenated prices (a discount block reads
// "-15% ¥98.00 ¥83.30"). Zero-decimal / high-denomination currencies reach
// genuinely large market prices, so the cap is per source currency.
const HIGH_DENOM_CURRENCIES = new Set(['JPY', 'KRW', 'IDR', 'VND', 'CLP', 'COP', 'CRC']);
function priceCap(): number {
	return HIGH_DENOM_CURRENCIES.has(sourceCurrency ?? '') ? 1e11 : 1e8;
}

// A discount block reads "-15% ¥98.00 ¥83.30" — several numbers separated by
// the currency symbol / percent. Take the LAST plausible price token (the
// final price comes after the struck original), never the concatenation.
function parseNumeric(raw: string): number | null {
	const line = String(raw).split(/\r?\n/).find((l) => /\d/.test(l)) ?? String(raw);
	const tokens = line.match(/\d[\d.,   ]*\d|\d/g);
	if (!tokens) return null;

	const cap = priceCap();
	for (let i = tokens.length - 1; i >= 0; i--) {
		const value = tokenToNumber(tokens[i]);
		if (value != null && value > 0 && value <= cap) return value;
	}
	return null;
}

function parsePrice(element: HTMLElement): number | null {
	if (element.classList.contains('game_area_purchase_game_dropdown_menu_item_text') && sourceCurrency) {
		return extractMarketPrice(element.textContent || '', sourceCurrency, { allowExtraDigits: true });
	}

	const priceFinal = element.dataset ? element.dataset.priceFinal : undefined;
	if (priceFinal) {
		const value = Number(priceFinal) / 100;
		return Number.isFinite(value) && value > 0 ? value : null;
	}

	const clone = element.cloneNode(true) as HTMLElement;
	// Drop the struck original price and the "-NN%" badge so a discount block
	// leaves only the final price behind.
	clone
		.querySelectorAll(
			'strike, del, s, .discount_original_price, .discount_pct, .includes_games, ' +
				'[class*=StrikeThrough], [class*=OriginalPrice], [class*=DiscountPct], [class*=Discount_Percentage]',
		)
		.forEach((n) => n.remove());

	// Prefer an explicit final-price node when the block exposes one.
	const finalNode = clone.querySelector<HTMLElement>(
		'.discount_final_price, [class*=SalePrice], [class*=FinalPrice]',
	);
	const target = finalNode ?? clone;
	return parseNumeric(target.innerText || target.textContent || '');
}

function injectPrice(element: HTMLElement, forceInline = false): void {
	if (shouldSkip(element)) return;
	if (!sourceCurrency || rate == null) return;

	const price = parsePrice(element);
	if (!price) return;

	const convertedText = `≈${formatTarget(price * rate)}`;

	const classList = String(element.className || '');
	const parenthesize =
		forceInline ||
		element.id === 'marketWalletBalanceAmount' ||
		classList.includes('market_listing_price_with_fee') ||
		classList.includes('market_activity_price') ||
		String(element.parentElement?.parentElement?.className || '').includes('item_market_actions');

	// Never rewrite the element's content — just append the hint, so Steam's
	// own markup (discount badge, strikethrough, layout) stays intact.
	element.append(makeSpan('scc-hint', parenthesize ? `(${convertedText})` : convertedText));
	element.setAttribute('data-scc-done', '1');
}

function scanLooseCartPrices(root: Document | HTMLElement): void {
	if (!sourceCurrencySign) return;
	if (!EXTRA_SCAN_PATHS.some((p) => location.pathname.startsWith(p))) return;

	const sign = sourceCurrencySign;
	const start: Node = root.nodeType === 1 ? root : document.body;
	const walker = document.createTreeWalker(start, NodeFilter.SHOW_ELEMENT);
	const targets: HTMLElement[] = [];

	let node: Node | null = walker.currentNode;
	while (node) {
		if (node instanceof HTMLElement && node.childElementCount === 0 && !node.hasAttribute('data-scc-done')) {
			const text = (node.textContent || '').trim();
			if (
				text.length > 0 &&
				text.length <= 24 &&
				text.includes(sign) &&
				/\d/.test(text) &&
				!/[A-Za-zА-Яа-яЁё]{3,}/.test(text.split(sign).join(' '))
			) {
				targets.push(node);
			}
		}
		node = walker.nextNode();
	}

	for (const el of targets) {
		try {
			injectPrice(el, true);
		} catch (error) {
			log('cart inject error', error, el);
		}
	}
}

// The client's instant-search dropdown is a React component with hashed
// classes. Anchor on the stable #searchSuggestions… container and each app
// link, then convert the last price-bearing leaf in the row (the final
// discounted price comes after the struck original).
function scanSearchSuggest(root: Document | HTMLElement): void {
	if (!sourceCurrencySign) return;
	const sign = sourceCurrencySign;
	const scope = root instanceof Element ? root : document;

	for (const box of Array.from(scope.querySelectorAll('[id^=searchSuggestions], .search_suggest, #search_suggestion_contents'))) {
		for (const row of Array.from(box.querySelectorAll<HTMLElement>('a[href*="/app/"], a[href*="/bundle/"], a.match'))) {
			const leaves = Array.from(row.querySelectorAll<HTMLElement>('*')).filter(
				(el) =>
					el.childElementCount === 0 &&
					(el.textContent || '').includes(sign) &&
					/\d/.test(el.textContent || ''),
			);
			const last = leaves[leaves.length - 1];
			if (last && !last.hasAttribute('data-scc-done')) {
				try {
					injectPrice(last, false);
				} catch (error) {
					log('suggest inject error', error, last);
				}
			}
		}
	}
}

// The React inventory has fully hashed class names. Anchor on the stable
// "market/listings" link and convert the price line(s) next to it.
function scanInventoryPrices(root: Document | HTMLElement): void {
	if (!sourceCurrencySign || !location.pathname.includes('/inventory')) return;
	const sign = sourceCurrencySign;
	const scope = root instanceof Element ? root : document;

	for (const link of Array.from(scope.querySelectorAll<HTMLAnchorElement>('a[href*="/market/listings/"]'))) {
		const container = link.parentElement;
		if (!container) continue;
		for (const div of Array.from(container.querySelectorAll<HTMLElement>('div'))) {
			if (
				div.childElementCount === 0 &&
				!div.hasAttribute('data-scc-done') &&
				(div.textContent || '').includes(sign) &&
				/\d/.test(div.textContent || '')
			) {
				try {
					injectPrice(div, true);
				} catch (error) {
					log('inventory inject error', error, div);
				}
			}
		}
	}
}

// New Steam UI widgets (recommendations, feeds, capsules) are React with
// hashed class names, but the price is always a leaf element whose text is
// exactly a price in the wallet currency. Convert those directly.
const BARE_PRICE_RE = /^[^\p{L}\n]*$/u;

function scanBarePrices(root: Document | HTMLElement): void {
	if (!sourceCurrencySign) return;
	const sign = sourceCurrencySign;
	const scope = root instanceof Element ? root : document.body;

	let leaves: NodeListOf<HTMLElement>;
	try {
		leaves = scope.querySelectorAll<HTMLElement>(
			'span:not(:has(*)):not([data-scc-done]), div:not(:has(*)):not([data-scc-done]), p:not(:has(*)):not([data-scc-done])',
		);
	} catch {
		return; // :has unsupported
	}

	for (const el of Array.from(leaves)) {
		const t = (el.textContent || '').trim();
		if (t.length < 2 || t.length > 18 || !t.includes(sign) || !/\d/.test(t)) continue;
		if (!BARE_PRICE_RE.test(t.split(sign).join(' '))) continue; // sign + number, no words
		try {
			injectPrice(el, false);
		} catch (error) {
			log('bare price inject error', error, el);
		}
	}
}

function runInjection(root: Document | HTMLElement = document): void {
	if (!sourceCurrency || rate == null) return;

	const ctx = currentMarketContext();
	if (isCommunityMarketPage()) {
		const headerWallet = document.getElementById('header_wallet_balance');
		if (headerWallet) {
			try {
				injectPrice(headerWallet);
			} catch (error) {
				log('header wallet inject error', error, headerWallet);
			}
		}
		if (ctx) {
			marketController?.scan(root, ctx);
		}
		return;
	}

	const prices = Array.from(root.querySelectorAll<HTMLElement>(SELECTORS));
	// When selectors match both a price element and one of its ancestors,
	// keep only the innermost so the hint is appended once.
	const containers = new Set<Element>();
	for (const price of prices) {
		for (let parent = price.parentElement; parent && !containers.has(parent); parent = parent.parentElement) {
			containers.add(parent);
		}
	}
	for (const priceNode of prices) {
		if (containers.has(priceNode)) continue;
		try {
			injectPrice(priceNode);
		} catch (error) {
			log('inject error', error, priceNode);
		}
	}
	scanLooseCartPrices(root);
	scanInventoryPrices(root);
	scanSearchSuggest(root);
	scanBarePrices(root);
	if (ctx) {
		marketController?.scan(root, ctx);
	}
}

let followupTimer = 0;

function scheduleInjection(): void {
	if (!injectScheduled) {
		injectScheduled = true;
		requestAnimationFrame(() => {
			injectScheduled = false;
			runInjection(document);
		});
	}
	// Prices often load asynchronously into elements that already exist (the
	// inventory market price, lazy capsules). Re-scan shortly after the batch.
	if (followupTimer) clearTimeout(followupTimer);
	followupTimer = window.setTimeout(() => {
		followupTimer = 0;
		runInjection(document);
	}, 500);
}

function isOwnHintNode(node: Node): boolean {
	const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
	return Boolean(el?.closest('.scc-hint'));
}

function isOwnMutation(mutation: MutationRecord): boolean {
	if (mutation.type === 'childList') {
		const changed = [...Array.from(mutation.addedNodes), ...Array.from(mutation.removedNodes)];
		// If Steam/React removed our hint from a previously converted element, re-scan so it comes back.
		if (
			mutation.addedNodes.length === 0 &&
			mutation.removedNodes.length > 0 &&
			Array.from(mutation.removedNodes).every(isOwnHintNode) &&
			mutation.target instanceof Element &&
			mutation.target.hasAttribute('data-scc-source')
		) {
			return false;
		}
		return changed.length > 0 && changed.every(isOwnHintNode);
	}
	return isOwnHintNode(mutation.target);
}

function startObserver(): void {
	if (observerStarted || !document.body) return;
	observerStarted = true;

	const observer = new MutationObserver((mutations) => {
		if (mutations.every(isOwnMutation)) return;
		if (!sourceCurrency && triggerRefresh) {
			triggerRefresh();
		}
		scheduleInjection();
	});
	observer.observe(document.body, { childList: true, subtree: true, characterData: true });

	// Tear everything down before the context is discarded, so nothing lingers
	// if the page is a SPA and swaps content without a full reload.
	window.addEventListener(
		'pagehide',
		() => {
			observer.disconnect();
			if (followupTimer) {
				clearTimeout(followupTimer);
				followupTimer = 0;
			}
			marketController?.dispose();
			marketController = null;
			observerStarted = false;
		},
		{ once: true },
	);

	setTimeout(scheduleInjection, 1000);
	setTimeout(scheduleInjection, 2500);
}

const TARGET_CACHE_KEY = 'scc_target_currency';
const RATE_SOURCE_CACHE_KEY = 'scc_rate_source';

function readCachedSettings(): void {
	try {
		const target = localStorage.getItem(TARGET_CACHE_KEY);
		if (target && /^[A-Z]{3}$/.test(target)) targetCurrency = target;
		preferFreedomBank = localStorage.getItem(RATE_SOURCE_CACHE_KEY) === 'freedom_bank';
	} catch {
		/* localStorage may be unavailable */
	}
}

function clearPriceHints(): void {
	marketController?.clear();
	document.querySelectorAll('.scc-hint').forEach((hint) => hint.remove());
	document.querySelectorAll('[data-scc-done]').forEach((element) => element.removeAttribute('data-scc-done'));
}

function run(): void {
	const host = location.hostname.toLowerCase();
	if (
		host !== 'store.steampowered.com' &&
		host !== 'steamcommunity.com' &&
		host !== 'checkout.steampowered.com'
	) {
		return;
	}

	addStyles();
	readCachedSettings();
	marketController = createMarketController(currentMarketContext);
	startObserver();

	let updating = false;
	let timer = 0;
	let stopped = false;
	const refresh = async () => {
		if (updating || stopped || document.hidden) return;
		updating = true;
		try {
			const previousTarget = targetCurrency;
			const previousProvider = preferFreedomBank;
			try {
				const settings = safeParseJSON<{
					target_currency?: string;
					rate_source?: string;
					wallet_currency?: string;
				}>(await getSettings());
				if (settings?.target_currency && /^[A-Za-z]{3}$/.test(settings.target_currency)) {
					targetCurrency = settings.target_currency.toUpperCase();
					preferFreedomBank = settings.rate_source === 'freedom_bank';
					if (settings.wallet_currency && /^[A-Za-z]{3}$/.test(settings.wallet_currency)) {
						backendWalletCurrency = settings.wallet_currency.toUpperCase();
					}
					localStorage.setItem(TARGET_CACHE_KEY, targetCurrency);
					localStorage.setItem(RATE_SOURCE_CACHE_KEY, preferFreedomBank ? 'freedom_bank' : 'currency_api');
				}
			} catch {
				/* Keep the last known settings if the backend is unavailable. */
			}
			if (stopped) return;
			const wallet = detectCurrencyFromWallet();
			const domCurrency = !wallet ? detectCurrencyFromPageDom() : null;
			const liveCurrency = wallet?.abbr ?? domCurrency?.abbr ?? backendWalletCurrency ?? null;
			const currencyChanged = liveCurrency !== null && liveCurrency !== sourceCurrency;
			const changed = previousTarget !== targetCurrency || previousProvider !== preferFreedomBank || currencyChanged;
			if (changed) {
				rate = null;
				clearPriceHints();
			}
			if (rate !== null) return;
			if (!sourceCurrency || currencyChanged) {
				const detected = detectCurrentCurrency(wallet, domCurrency);
				if (!detected) return;
				sourceCurrency = detected.abbr;
				sourceCurrencySign = detected.sign;
			}
			if (sourceCurrency === targetCurrency) return;

			rate = 1 / await getRate(targetCurrency, sourceCurrency, preferFreedomBank);
			log(
				'source:',
				sourceCurrency,
				'target:',
				targetCurrency,
				'provider:',
				preferFreedomBank ? 'freedom_bank' : 'currency_api',
				'rate 1',
				sourceCurrency,
				'=',
				rate,
				targetCurrency,
			);
			if (!stopped) scheduleInjection();
		} catch (error) {
			log('rate fetch failed', error);
		} finally {
			updating = false;
			if (!stopped && !document.hidden) {
				const retryMs = !sourceCurrency ? 1000 : rate === null && sourceCurrency !== targetCurrency ? 5000 : 2000;
				timer = window.setTimeout(() => void refresh(), retryMs);
			}
		}
	};

	triggerRefresh = () => {
		if (stopped || updating) return;
		clearTimeout(timer);
		timer = window.setTimeout(() => void refresh(), 150);
	};

	const onVisibility = () => {
		clearTimeout(timer);
		void refresh();
	};
	document.addEventListener('visibilitychange', onVisibility);
	window.addEventListener('pagehide', () => {
		stopped = true;
		triggerRefresh = null;
		clearTimeout(timer);
		document.removeEventListener('visibilitychange', onVisibility);
	}, { once: true });
	void refresh();
}

export default async function main(): Promise<void> {
	if (document.readyState === 'loading') {
		await new Promise<void>((resolve) =>
			window.addEventListener('DOMContentLoaded', () => resolve(), { once: true }),
		);
	}
	run();
}
