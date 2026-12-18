/**
 * Steam Community Market & Inventory Sell Dialog currency converter.
 *
 * Covers:
 * - Classic Market home, search, item listings, commodity order summaries/books,
 *   My Active Listings, My Market History, Newly Listed / Recently Sold,
 *   recent item activity, Buy Order & Buy Now dialogs.
 * - New Beta Community Market React UI (`#CommunityTemplate`) + Recharts hover tooltips.
 * - Classic jqPlot graph hover tooltips (`#pricehistory`, `#orders_histogram`),
 *   including inside the Inventory Sell Dialog.
 * - Live price conversion hints next to Inventory Sell & Market Buy Order inputs.
 */
import { tokenToNumber } from '../shared/price-number';
import { STEAM_CURRENCIES } from '../shared/steam-currencies';

export interface MarketContext {
	sourceCurrency: string;
	sourceCurrencySign: string | null;
	targetCurrency: string;
	rate: number;
	formatTarget: (value: number, precise?: boolean) => string;
}

const BETA_MARKET_ROOT = '#CommunityTemplate';
const RECHARTS_TOOLTIP_SELECTOR = '.recharts-tooltip-wrapper';
const CLASSIC_GRAPH_ROOTS = '#pricehistory.jqplot-target, #orders_histogram.jqplot-target';
const CLASSIC_TOOLTIP_SELECTOR = '#pricehistory .jqplot-highlighter-tooltip, #orders_histogram .jqplot-highlighter-tooltip';
const CLASSIC_PRICE_INPUT_SELECTOR =
	'#market_sell_currency_input, #market_sell_buyercurrency_input, #market_buy_commodity_input_price';

// Extra currency text tokens Steam uses on Community Market / localized pages.
const CURRENCY_TOKEN_ALIASES: Record<string, string[]> = {
	RUB: ['₽', 'pуб.', 'руб.', 'pуб', 'руб', 'RUB'],
	UAH: ['₴', 'грн.', 'грн', 'UAH'],
	KZT: ['₸', 'тг.', 'тг', 'KZT'],
	TRY: ['₺', 'TL', 'TRY'],
	EUR: ['€', 'EUR'],
	GBP: ['£', 'GBP'],
	USD: ['USD', '$'],
	CNY: ['¥', 'CNY', 'RMB'],
	JPY: ['¥', 'JPY'],
	BYN: ['Br', 'BYN'],
};

interface CurrencyTokenSpec {
	abbr: string;
	token: string;
	isWord: boolean;
	prefixRe: RegExp;
	suffixRe: RegExp;
}

const NUMBER_PATTERN = '\\d[\\d.,\\s\\u00A0\\u202F]*\\d|\\d';

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildTokenSpec(abbr: string, token: string): CurrencyTokenSpec {
	const escaped = escapeRegExp(token);
	const isWord = /^[\p{L}.]+$/u.test(token);
	const leftWordGuard = isWord ? '(?:^|[^\\p{L}\\d])' : '(?:^|[^\\p{L}])';
	const rightWordGuard = isWord ? '(?=$|[^\\p{L}\\d])' : '(?=$|[^\\p{L}])';
	// Special guard so "$" does not match "HK$", "CDN$", "ARS$", "A$", "S$", "R$", "NZ$", "NT$", "Mex$", "COL$", "CLP$".
	const prefixLeft = token === '$' ? '(?:^|[^\\p{L}\\d$])' : leftWordGuard;
	const suffixRight = token === '$' ? '(?=$|[^\\p{L}\\d$])' : rightWordGuard;
	return {
		abbr,
		token,
		isWord,
		prefixRe: new RegExp(`${prefixLeft}(${escaped})\\s*(${NUMBER_PATTERN})(?:[.,]-{1,2})?`, 'giu'),
		suffixRe: new RegExp(`(?:^|[^\\p{L}\\d])(${NUMBER_PATTERN})(?:[.,]-{1,2})?\\s*(${escaped})${suffixRight}`, 'giu'),
	};
}

// Longest tokens first so multi-char symbols ("CDN$", "HK$", "pуб.") win over "$".
const ALL_TOKEN_SPECS: CurrencyTokenSpec[] = (() => {
	const pairs: Array<{ abbr: string; token: string }> = [];
	const seen = new Set<string>();
	const add = (abbr: string, token: string) => {
		const key = `${abbr}:${token}`;
		if (!token || seen.has(key)) return;
		seen.add(key);
		pairs.push({ abbr, token });
	};
	for (const cur of STEAM_CURRENCIES) {
		add(cur.abbr, cur.symbol);
		add(cur.abbr, cur.abbr);
		for (const alias of CURRENCY_TOKEN_ALIASES[cur.abbr] ?? []) {
			add(cur.abbr, alias);
		}
	}
	pairs.sort((a, b) => b.token.length - a.token.length);
	return pairs.map((p) => buildTokenSpec(p.abbr, p.token));
})();

// Tokens shared by multiple Steam currencies (e.g. ¥ = CNY/JPY, kr = NOK/SEK).
const SHARED_SYMBOL_GROUPS = new Map<string, Set<string>>();
for (const cur of STEAM_CURRENCIES) {
	const group = SHARED_SYMBOL_GROUPS.get(cur.symbol) ?? new Set<string>();
	group.add(cur.abbr);
	SHARED_SYMBOL_GROUPS.set(cur.symbol, group);
}

export interface PriceMatch {
	abbr: string;
	token: string;
	amount: number;
	start: number;
	end: number;
}

const HIGH_DENOM_CURRENCIES = new Set(['JPY', 'KRW', 'IDR', 'VND', 'CLP', 'COP', 'CRC']);

function priceCapFor(abbr: string): number {
	return HIGH_DENOM_CURRENCIES.has(abbr) ? 1e11 : 1e8;
}

function matchWithSpec(text: string, spec: CurrencyTokenSpec, out: PriceMatch[]): void {
	const cap = priceCapFor(spec.abbr);
	for (const re of [spec.prefixRe, spec.suffixRe]) {
		re.lastIndex = 0;
		let m: RegExpExecArray | null;
		while ((m = re.exec(text)) !== null) {
			const isPrefix = re === spec.prefixRe;
			const tokenStr = isPrefix ? m[1] : m[2];
			const numStr = isPrefix ? m[2] : m[1];
			const amount = tokenToNumber(numStr);
			if (amount !== null && amount > 0 && amount <= cap) {
				const tokenIdx = m[0].indexOf(tokenStr);
				const numIdx = m[0].indexOf(numStr);
				const relStart = Math.min(tokenIdx, numIdx);
				const relEnd = Math.max(tokenIdx + tokenStr.length, numIdx + numStr.length);
				out.push({
					abbr: spec.abbr,
					token: tokenStr,
					amount,
					start: m.index + relStart,
					end: m.index + relEnd,
				});
			}
			if (m.index === re.lastIndex) re.lastIndex += 1;
		}
	}
}

export interface ExtractPriceOptions {
	allowExtraDigits?: boolean;
}

function collectDedupedMatches(text: string, expected?: string): PriceMatch[] {
	const rawMatches: PriceMatch[] = [];
	for (const spec of ALL_TOKEN_SPECS) {
		matchWithSpec(text, spec, rawMatches);
	}
	if (rawMatches.length === 0) return [];

	// Deduplicate overlapping spans: prefer longer match, then longer token, then expected currency.
	rawMatches.sort((a, b) => {
		const lenDiff = b.end - b.start - (a.end - a.start);
		if (lenDiff !== 0) return lenDiff;
		const tokDiff = b.token.length - a.token.length;
		if (tokDiff !== 0) return tokDiff;
		if (expected) {
			const expDiff = Number(b.abbr === expected) - Number(a.abbr === expected);
			if (expDiff !== 0) return expDiff;
		}
		return a.start - b.start;
	});

	const deduped: PriceMatch[] = [];
	for (const m of rawMatches) {
		const overlaps = deduped.some((d) => m.start < d.end && d.start < m.end);
		if (!overlaps) deduped.push(m);
	}
	return deduped;
}

export interface ExtractedMarketPrice {
	amount: number;
	matchedText: string;
	hasExtraDigits: boolean;
}

/**
 * Extracts a single unambiguous price match in `expectedCurrency` from `text`.
 * Returns `null` if the text contains a price in a conflicting currency,
 * multiple prices, or (unless `allowExtraDigits` is true) unrelated numbers.
 */
export function extractMarketPriceMatch(
	text: string,
	expectedCurrency: string,
	options: ExtractPriceOptions = {},
): ExtractedMarketPrice | null {
	const expected = expectedCurrency.toUpperCase();
	const deduped = collectDedupedMatches(text, expected);
	if (deduped.length === 0) return null;

	const expectedMatches: PriceMatch[] = [];
	for (const m of deduped) {
		const sharedGroup = SHARED_SYMBOL_GROUPS.get(m.token);
		const matchesExpected = m.abbr === expected || Boolean(sharedGroup?.has(expected));
		if (matchesExpected) {
			expectedMatches.push(m);
		} else {
			// Text explicitly displays a different currency (e.g. "$1.50 USD" on a KZT wallet).
			return null;
		}
	}

	if (expectedMatches.length !== 1) return null;

	const match = expectedMatches[0];
	const remaining = `${text.slice(0, match.start)} ${text.slice(match.end)}`;
	const hasExtraDigits = /\d/.test(remaining);
	if (hasExtraDigits && !options.allowExtraDigits) return null;

	return {
		amount: match.amount,
		matchedText: text.slice(match.start, match.end).trim(),
		hasExtraDigits,
	};
}

export function extractMarketPrice(
	text: string,
	expectedCurrency: string,
	options: ExtractPriceOptions = {},
): number | null {
	return extractMarketPriceMatch(text, expectedCurrency, options)?.amount ?? null;
}

const AMBIGUOUS_DETECT_TOKENS = new Set(['¥', 'kr', '$', 'R', 'Br', 'P']);

/**
 * Fallback currency detector for pages that omit both `g_rgWalletInfo` and
 * `<meta itemprop="priceCurrency">` (such as Beta Community Market `#CommunityTemplate`
 * and `checkout.steampowered.com`). Returns a currency only when visible price
 * leaves unambiguously agree on one non-ambiguous currency.
 */
export function detectCurrencyFromPageDom(): { abbr: string; sign: string } | null {
	const host = location.hostname.toLowerCase();
	const betaRoot = document.querySelector<HTMLElement>(BETA_MARKET_ROOT);
	const candidates: HTMLElement[] = betaRoot
		? Array.from(betaRoot.querySelectorAll<HTMLElement>('span, div, td'))
		: host === 'checkout.steampowered.com'
			? Array.from(
					document.querySelectorAll<HTMLElement>(
						'#review_subtotal_value, #review_total_value, #checkout_review_cart_area .price, .checkout_content .price, .payment_method_total',
					),
				)
			: host === 'store.steampowered.com'
				? Array.from(
						document.querySelectorAll<HTMLElement>(
							'.discount_final_price, .game_purchase_price, .search_price, div[class*=StoreSalePriceBox], .StoreSalePriceWidgetContainer div',
						),
					).slice(0, 80)
				: [];
	if (candidates.length === 0) return null;

	const observed = new Set<string>();
	for (const el of candidates) {
		if (el.closest(BETA_IGNORED_ANCESTORS)) continue;
		const text = getOwnTextWithoutHints(el);
		if (!text || text.length > 60 || !/\d/.test(text)) continue;

		const matches = collectDedupedMatches(text);
		for (const m of matches) {
			if (AMBIGUOUS_DETECT_TOKENS.has(m.token)) continue;
			observed.add(m.abbr);
			if (observed.size > 1) return null;
		}
	}

	if (observed.size !== 1) return null;
	const [abbr] = Array.from(observed);
	const info = STEAM_CURRENCIES.find((c) => c.abbr === abbr);
	return info ? { abbr: info.abbr, sign: info.symbol } : null;
}

export function isCommunityMarketPage(): boolean {
	return location.hostname.toLowerCase() === 'steamcommunity.com' && location.pathname.startsWith('/market');
}

export function isCommunityInventoryPage(): boolean {
	return location.hostname.toLowerCase() === 'steamcommunity.com' && location.pathname.includes('/inventory');
}

export function isBetaMarketPage(): boolean {
	return isCommunityMarketPage() && document.querySelector(BETA_MARKET_ROOT) !== null;
}

function getOwnTextWithoutHints(element: HTMLElement): string {
	if (!element.querySelector('.scc-hint')) {
		return (element.textContent || '').trim();
	}
	const clone = element.cloneNode(true) as HTMLElement;
	clone.querySelectorAll('.scc-hint').forEach((n) => n.remove());
	return (clone.textContent || '').trim();
}

function isHiddenByStyle(element: HTMLElement): boolean {
	try {
		const style = window.getComputedStyle(element);
		return style.display === 'none' || style.visibility === 'hidden';
	} catch {
		return false;
	}
}

function makeHintSpan(className: string, text: string): HTMLSpanElement {
	const span = document.createElement('span');
	span.className = className;
	span.textContent = text;
	return span;
}

function setElementHint(
	element: HTMLElement,
	sourceText: string,
	hintText: string,
	extraClass: string,
): void {
	const existing = Array.from(element.children).find(
		(child): child is HTMLElement => child instanceof HTMLElement && child.classList.contains('scc-hint'),
	);
	if (
		existing &&
		element.getAttribute('data-scc-done') === '1' &&
		element.getAttribute('data-scc-source') === sourceText &&
		existing.textContent === hintText
	) {
		return;
	}

	element.querySelectorAll(':scope > .scc-hint').forEach((n) => n.remove());
	element.append(makeHintSpan(`scc-hint scc-market-hint ${extraClass}`.trim(), hintText));
	element.setAttribute('data-scc-done', '1');
	element.setAttribute('data-scc-source', sourceText);
}

function convertMarketElement(
	element: HTMLElement,
	ctx: MarketContext,
	extraClass = '',
	parenthesize = false,
): void {
	if (element.classList.contains('scc-hint') || element.closest('.scc-hint')) return;

	const text = getOwnTextWithoutHints(element);
	if (!text) return;

	// If already converted with identical source text and hint still present, skip work.
	if (
		element.getAttribute('data-scc-done') === '1' &&
		element.getAttribute('data-scc-source') === text &&
		Array.from(element.children).some((c) => c.classList.contains('scc-hint'))
	) {
		return;
	}

	const amount = extractMarketPrice(text, ctx.sourceCurrency);
	if (amount === null) return;

	const formatted = `≈${ctx.formatTarget(amount * ctx.rate, true)}`;
	setElementHint(element, text, parenthesize ? `(${formatted})` : formatted, extraClass);
}

// --- Classic Steam Community Market ---

const CLASSIC_STACKED_SELECTORS = [
	'#searchResultsRows .market_listing_price_with_fee',
	'#sellListingsTable .market_listing_price_with_fee',
	'#soldListingTable .market_listing_price_with_fee',
	'#tabContentsMyMarketHistory .market_listing_price',
	'.market_commodity_orders_table td:first-child',
].join(', ');

const CLASSIC_INLINE_SELECTORS = [
	'#marketWalletBalanceAmount',
	'#tabContentsMyListings .market_listing_price span[title]',
	'.market_commodity_order_summary .market_commodity_orders_header_promote',
	'#market_commodity_buyrequests .market_commodity_orders_header_promote',
	'#market_commodity_forsale .market_commodity_orders_header_promote',
	'.market_activity_price',
	'#market_buy_commodity_order_total',
	'#market_buynow_dialog_totals_subtotal',
	'#market_buynow_dialog_totals_publisherfee',
	'#market_buynow_dialog_totals_steamfee',
	'#market_buynow_dialog_totals_total',
	'#market_buynow_dialog_paymentinfo_walletbalance',
].join(', ');

function scanClassicMarket(root: Document | HTMLElement, ctx: MarketContext): void {
	const scope = root instanceof Element ? root : document;

	// 1. Search / browse rows where `.market_table_value` wraps `.normal_price` / `.sale_price`.
	for (const cell of Array.from(scope.querySelectorAll<HTMLElement>('.market_listing_their_price'))) {
		const withFee = cell.querySelector<HTMLElement>('.market_listing_price_with_fee');
		if (withFee && !isHiddenByStyle(withFee)) {
			convertMarketElement(withFee, ctx, 'scc-market-stacked');
			continue;
		}
		const normalPrice = cell.querySelector<HTMLElement>(
			'.normal_price[data-price], .normal_price:not(.market_table_value)',
		);
		if (normalPrice && !isHiddenByStyle(normalPrice)) {
			convertMarketElement(normalPrice, ctx, 'scc-market-stacked');
			continue;
		}
		const salePrice = cell.querySelector<HTMLElement>('.sale_price');
		if (salePrice && !isHiddenByStyle(salePrice)) {
			convertMarketElement(salePrice, ctx, 'scc-market-stacked');
		}
	}

	// 2. Stacked table cells (listings, history, newly listed/sold, commodity order books).
	for (const el of Array.from(scope.querySelectorAll<HTMLElement>(CLASSIC_STACKED_SELECTORS))) {
		if (isHiddenByStyle(el)) continue;
		convertMarketElement(el, ctx, 'scc-market-stacked');
	}

	// 3. Inline market prices (active listings buyer/seller spans, commodity summary headers,
	//    recent activity, buy-order/buy-now dialog totals, market wallet balance).
	for (const el of Array.from(scope.querySelectorAll<HTMLElement>(CLASSIC_INLINE_SELECTORS))) {
		if (isHiddenByStyle(el)) continue;
		const parenthesize =
			el.id === 'marketWalletBalanceAmount' || el.classList.contains('market_activity_price');
		convertMarketElement(el, ctx, 'scc-market-inline', parenthesize);
	}

	// 4. My Buy Orders in `#tabContentsMyListings` (may not use span[title]).
	for (const el of Array.from(
		scope.querySelectorAll<HTMLElement>('#tabContentsMyListings .market_listing_my_price .market_table_value'),
	)) {
		if (el.querySelector('span[title]')) continue;
		if (isHiddenByStyle(el)) continue;
		convertMarketElement(el, ctx, 'scc-market-stacked');
	}
}

// --- New Beta Community Market (#CommunityTemplate) ---

const BETA_IGNORED_ANCESTORS =
	'.scc-hint, svg, canvas, script, style, input, textarea, select, option, template, noscript, .recharts-wrapper, .recharts-surface, [class*="recharts"]';

function scanBetaMarket(root: Document | HTMLElement, ctx: MarketContext): void {
	const betaRoot = document.querySelector<HTMLElement>(BETA_MARKET_ROOT);
	if (!betaRoot) return;
	const scope = root instanceof Element && betaRoot.contains(root) ? root : betaRoot;

	// Fast text-first filtering avoids calling getComputedStyle/getBoundingClientRect on non-price nodes.
	const candidates = scope.querySelectorAll<HTMLElement>('span, div, td');
	for (const el of Array.from(candidates)) {
		if (el.closest(BETA_IGNORED_ANCESTORS)) continue;

		// Only convert leaf price containers (no non-hint child elements).
		let hasNonHintChild = false;
		for (const child of Array.from(el.children)) {
			if (!child.classList.contains('scc-hint')) {
				hasNonHintChild = true;
				break;
			}
		}
		if (hasNonHintChild) continue;

		const text = getOwnTextWithoutHints(el);
		if (!text || text.length > 120 || !/\d/.test(text)) continue;

		const match = extractMarketPriceMatch(text, ctx.sourceCurrency, { allowExtraDigits: true });
		if (match === null) continue;
		if (isHiddenByStyle(el)) continue;

		const converted = ctx.formatTarget(match.amount * ctx.rate, true);
		const hintText = match.hasExtraDigits ? `(${match.matchedText} ≈${converted})` : `≈${converted}`;
		setElementHint(el, text, hintText, 'scc-market-beta');
	}
}

// --- Chart Tooltips (Recharts on Beta Market & React Inventory Sell Modal + Classic jqPlot) ---

function updateRechartsTooltips(ctx: MarketContext): void {
	const tooltips = document.querySelectorAll<HTMLElement>(RECHARTS_TOOLTIP_SELECTOR);
	for (const tooltip of Array.from(tooltips)) {
		tooltip.querySelectorAll('.scc-chart-tooltip-hint').forEach((n) => n.remove());
		if (isHiddenByStyle(tooltip)) continue;

		const leaves = tooltip.querySelectorAll<HTMLElement>('div, span, p, li');
		for (const leaf of Array.from(leaves)) {
			if (leaf.children.length > 0) continue;
			if (leaf.classList.contains('scc-hint') || leaf.closest('.scc-hint')) continue;

			const text = (leaf.textContent || '').trim();
			if (!text || text.length > 180 || !/\d/.test(text)) continue;

			const amount = extractMarketPrice(text, ctx.sourceCurrency, { allowExtraDigits: true });
			if (amount === null) continue;

			const row = document.createElement('div');
			row.className = 'scc-hint scc-chart-tooltip-hint';
			row.textContent = `≈${ctx.formatTarget(amount * ctx.rate, true)}`;
			try {
				row.style.color = window.getComputedStyle(leaf).color;
			} catch {
				/* inherit default color */
			}
			leaf.insertAdjacentElement('afterend', row);
		}
	}
}

function updateClassicGraphTooltips(ctx: MarketContext): void {
	const tooltips = document.querySelectorAll<HTMLElement>(CLASSIC_TOOLTIP_SELECTOR);
	for (const tooltip of Array.from(tooltips)) {
		tooltip.querySelectorAll('.scc-chart-tooltip-hint').forEach((n) => n.remove());
		if (isHiddenByStyle(tooltip)) continue;

		const walker = document.createTreeWalker(tooltip, NodeFilter.SHOW_TEXT);
		let priceNode: Text | null = null;
		let priceAmount: number | null = null;
		let node = walker.nextNode();
		while (node) {
			const text = (node.textContent || '').trim();
			if (text && text.length <= 140 && /\d/.test(text)) {
				const amount = extractMarketPrice(text, ctx.sourceCurrency, { allowExtraDigits: true });
				if (amount !== null) {
					priceNode = node as Text;
					priceAmount = amount;
					break;
				}
			}
			node = walker.nextNode();
		}

		if (!priceNode || priceAmount === null) continue;

		const row = document.createElement('div');
		row.className = 'scc-hint scc-chart-tooltip-hint scc-classic-tooltip-hint';
		row.textContent = `≈${ctx.formatTarget(priceAmount * ctx.rate, true)}`;

		const parent = priceNode.parentElement;
		const ref: Node =
			parent?.classList.contains('jqplot-highlighter-tooltip') && priceNode.nextSibling?.nodeName === 'BR'
				? priceNode.nextSibling
				: parent && parent !== tooltip
					? parent
					: priceNode;
		ref.parentNode?.insertBefore(row, ref.nextSibling);
	}
}

// --- Live Price Inputs (Classic & React Sell Dialog / Market Buy Order Dialog) ---

let nextReactInputId = 1;

function getCurrencyTokensForContext(ctx: MarketContext): Set<string> {
	const set = new Set<string>([ctx.sourceCurrency.toUpperCase()]);
	if (ctx.sourceCurrencySign) set.add(ctx.sourceCurrencySign.trim());
	for (const alias of CURRENCY_TOKEN_ALIASES[ctx.sourceCurrency.toUpperCase()] ?? []) {
		set.add(alias);
	}
	return set;
}

/**
 * Finds the React currency input wrapper if `input` sits next to a standalone
 * currency-symbol badge (e.g. `<div>₸</div>` in the new React Sell / Buy modal).
 */
function findReactCurrencyInputAnchor(input: HTMLInputElement, ctx: MarketContext): HTMLElement | null {
	if (input.type !== 'text' && input.type !== 'number' && input.type !== '') return null;
	if (input.id === 'filter_control' || input.name === 'filter') return null;

	const tokens = getCurrencyTokensForContext(ctx);
	for (const container of [input.parentElement, input.parentElement?.parentElement]) {
		if (!container) continue;
		const hasCurrencyBadge = Array.from(container.children).some((child) => {
			if (child === input || child.contains(input) || child.classList.contains('scc-hint')) return false;
			const t = (child.textContent || '').trim();
			return t.length > 0 && t.length <= 6 && tokens.has(t);
		});
		if (hasCurrencyBadge) return container;
	}
	return null;
}

function getInputHintKey(input: HTMLInputElement): string {
	if (input.id) return input.id;
	if (!input.dataset.sccInputKey) {
		input.dataset.sccInputKey = `react_price_${nextReactInputId++}`;
	}
	return input.dataset.sccInputKey;
}

function updateLivePriceInput(input: HTMLInputElement, ctx: MarketContext): void {
	const isClassic = input.matches(CLASSIC_PRICE_INPUT_SELECTOR);
	const reactAnchor = isClassic ? null : findReactCurrencyInputAnchor(input, ctx);
	if (!isClassic && !reactAnchor) return;

	const key = getInputHintKey(input);
	const anchor: HTMLElement = reactAnchor ?? input;
	const scope =
		input.closest('#market_sell_dialog, #market_buyorder_dialog') || anchor.parentElement || document;
	const existing = scope.querySelector<HTMLElement>(`.scc-input-hint[data-scc-input="${CSS.escape(key)}"]`);

	const raw = input.value.trim();
	const tokenMatch = raw.match(/\d[\d.,\s\u00A0\u202F]*\d|\d/);
	const amount = tokenMatch ? tokenToNumber(tokenMatch[0]) : null;
	if (amount === null || amount <= 0 || isHiddenByStyle(input)) {
		existing?.remove();
		return;
	}

	const hintText = `≈${ctx.formatTarget(amount * ctx.rate, true)}`;
	if (existing && existing.textContent === hintText) return;

	existing?.remove();
	const span = makeHintSpan('scc-hint scc-input-hint', hintText);
	span.dataset.sccInput = key;
	anchor.insertAdjacentElement('afterend', span);
}

function scanLivePriceInputs(root: Document | HTMLElement, ctx: MarketContext): void {
	const scope = root instanceof Element ? root : document;
	for (const input of Array.from(scope.querySelectorAll<HTMLInputElement>('input'))) {
		updateLivePriceInput(input, ctx);
	}
}

// --- Styles & Lifecycle Controller ---

export const MARKET_STYLES = `
	.scc-market-stacked {
		display: block;
		margin-left: 0;
		margin-top: 1px;
		font-size: 88%;
		line-height: 1.15;
		text-align: center;
	}
	.scc-market-inline {
		margin-left: 5px;
		font-size: 90%;
	}
	.scc-market-beta {
		margin-left: 5px;
		font-size: 90%;
		opacity: 0.78;
	}
	.scc-chart-tooltip-hint {
		display: block;
		margin-left: 0;
		margin-top: 2px;
		font-size: 12px;
		line-height: 1.2;
		opacity: 0.95;
		white-space: nowrap;
	}
	.scc-classic-tooltip-hint {
		font-size: inherit;
		line-height: inherit;
		margin-top: 0;
	}
	.scc-input-hint {
		display: inline-block;
		margin-left: 8px;
		color: #c7d5e0;
		font-size: 12px;
		line-height: 22px;
		white-space: nowrap;
		vertical-align: middle;
	}
	.market_listing_their_price {
		min-width: 130px !important;
	}
	.market_listing_their_price .normal_price,
	.market_listing_their_price .sale_price,
	.market_listing_their_price .market_listing_price_with_fee,
	#tabContentsMyMarketHistory .market_listing_price,
	#sellListingsTable .market_listing_price_with_fee,
	#soldListingTable .market_listing_price_with_fee {
		white-space: nowrap;
	}
`;

export interface MarketController {
	scan: (root: Document | HTMLElement, ctx: MarketContext) => void;
	clear: () => void;
	dispose: () => void;
}

export function createMarketController(getContext: () => MarketContext | null): MarketController {
	let tooltipFrame = 0;
	let disposed = false;

	const scheduleTooltipUpdate = () => {
		if (tooltipFrame || disposed) return;
		tooltipFrame = requestAnimationFrame(() => {
			tooltipFrame = 0;
			if (disposed) return;
			const ctx = getContext();
			if (!ctx) return;
			if (document.querySelector('.recharts-wrapper')) {
				updateRechartsTooltips(ctx);
			}
			if (document.querySelector(CLASSIC_GRAPH_ROOTS)) {
				updateClassicGraphTooltips(ctx);
			}
		});
	};

	const onPointerMove = (event: Event) => {
		const target = event.target instanceof Element ? event.target : null;
		if (!target) return;
		if (target.closest('.recharts-wrapper') || target.closest(CLASSIC_GRAPH_ROOTS)) {
			scheduleTooltipUpdate();
		}
	};

	let inputSyncTimer = 0;
	const onInput = (event: Event) => {
		const target = event.target;
		if (!(target instanceof HTMLInputElement)) return;
		const ctx = getContext();
		if (!ctx) return;
		if (!target.matches(CLASSIC_PRICE_INPUT_SELECTOR) && !findReactCurrencyInputAnchor(target, ctx)) return;
		const dialog = target.closest<HTMLElement>('#market_sell_dialog, #market_buyorder_dialog') || document;
		const runSync = () => {
			if (disposed) return;
			const current = getContext();
			if (!current) return;
			scanLivePriceInputs(dialog, current);
			// Also refresh computed buy-order total when price input changes.
			const orderTotal = document.getElementById('market_buy_commodity_order_total');
			if (orderTotal && !isHiddenByStyle(orderTotal)) {
				convertMarketElement(orderTotal, current, 'scc-market-inline');
			}
		};
		runSync();
		// Steam updates the paired sell/buy input asynchronously on input/keyup.
		if (inputSyncTimer) clearTimeout(inputSyncTimer);
		inputSyncTimer = window.setTimeout(() => {
			inputSyncTimer = 0;
			runSync();
		}, 0);
	};

	const activeOnPage = isCommunityMarketPage() || isCommunityInventoryPage();
	if (activeOnPage) {
		document.addEventListener('pointermove', onPointerMove, true);
		document.addEventListener('input', onInput, true);
		document.addEventListener('keyup', onInput, true);
		document.addEventListener('change', onInput, true);
	}

	return {
		scan(root: Document | HTMLElement, ctx: MarketContext) {
			if (isCommunityMarketPage()) {
				if (isBetaMarketPage()) {
					scanBetaMarket(root, ctx);
					const walletEl = document.getElementById('marketWalletBalanceAmount');
					if (walletEl && !isHiddenByStyle(walletEl)) {
						convertMarketElement(walletEl, ctx, 'scc-market-inline', true);
					}
				} else {
					scanClassicMarket(root, ctx);
				}
			}
			if (activeOnPage) {
				scanLivePriceInputs(root, ctx);
				if (document.querySelector('.recharts-wrapper')) {
					updateRechartsTooltips(ctx);
				}
				if (document.querySelector(CLASSIC_GRAPH_ROOTS)) {
					updateClassicGraphTooltips(ctx);
				}
			}
		},
		clear() {
			document.querySelectorAll('.scc-chart-tooltip-hint, .scc-input-hint').forEach((n) => n.remove());
			document.querySelectorAll('[data-scc-source]').forEach((n) => n.removeAttribute('data-scc-source'));
		},
		dispose() {
			disposed = true;
			if (tooltipFrame) {
				cancelAnimationFrame(tooltipFrame);
				tooltipFrame = 0;
			}
			if (inputSyncTimer) {
				clearTimeout(inputSyncTimer);
				inputSyncTimer = 0;
			}
			if (activeOnPage) {
				document.removeEventListener('pointermove', onPointerMove, true);
				document.removeEventListener('input', onInput, true);
				document.removeEventListener('keyup', onInput, true);
				document.removeEventListener('change', onInput, true);
			}
		},
	};
}
