import { callable, findModule, findModuleExport } from '@steambrew/client';
import { getRate, safeParseJSON } from '../shared/exchange-rates';
import { tokenToNumber } from '../shared/price-number';
import { findCurrencyById } from '../shared/steam-currencies';

interface SteamClientState {
	cm: { GetServiceTransport(): unknown };
	GetCurrentUser(): { strAccountBalance?: string; strSteamID?: string };
}

interface WalletService {
	GetClientWalletDetails(transport: unknown, request: Record<string, never>): Promise<{
		BSuccess(): boolean;
		Body(): { currency_code(): number };
	}>;
}

const getSettings = callable<[], string>('get_settings');
const service = findModuleExport(
	(value) => typeof value?.GetClientWalletDetails === 'function',
) as WalletService | undefined;
const menu = findModule((m) => typeof m?.WalletBalance === 'string' && typeof m?.AccountMenuPopup === 'string');
const settingsPanel = findModule((m) => typeof m?.FatButtonRow === 'string' && typeof m?.Highlight === 'string');
const selector = [
	menu && `.${CSS.escape(menu.WalletBalance)}`,
	settingsPanel && `.${CSS.escape(settingsPanel.FatButtonRow)} .${CSS.escape(settingsPanel.Highlight)}`,
].filter(Boolean).join(', ');

async function convertBalance(client: SteamClientState, balance: string): Promise<string | null> {
	if (!service) return null;

	const [settingsJson, wallet] = await Promise.all([
		getSettings(),
		service.GetClientWalletDetails(client.cm.GetServiceTransport(), {}),
	]);
	if (!wallet.BSuccess()) return null;
	const currency = findCurrencyById(wallet.Body().currency_code())?.abbr;
	const settings = safeParseJSON<{ target_currency?: string; rate_source?: string }>(settingsJson);
	const target = settings?.target_currency ?? 'RUB';
	if (!currency || currency === target) return null;

	const decimals = new Intl.NumberFormat(undefined, { style: 'currency', currency })
		.resolvedOptions().maximumFractionDigits;
	const token = balance.match(/\d[\d.,\s]*\d|\d/g);
	const amount = token?.length === 1 ? tokenToNumber(token[0], decimals) : null;
	if (amount === null) return null;

	const format = new Intl.NumberFormat(undefined, { style: 'currency', currency: target, currencyDisplay: 'code' });
	const converted = amount === 0 ? 0 : amount / await getRate(target, currency, settings?.rate_source === 'freedom_bank');
	return Number.isFinite(converted) ? format.format(converted) : null;
}

interface Popup { window?: Window }

interface PopupManager {
	GetPopups(): Iterable<Popup>;
	AddPopupCreatedCallback(callback: (popup: Popup) => void): void;
	AddPopupDestroyedCallback(callback: (popup: Popup) => void): void;
}

const hintClass = 'scc-wallet-hint';
export const walletSettingsChanged = new EventTarget();

export function startWalletDisplay() {
	if (!selector) return;
	let resolution: { key: string; value: Promise<string | null>; expires: number } | undefined;

	const refresh = async (doc: Document) => {
		const client = window.App as (typeof window.App & SteamClientState) | undefined;
		const user = client?.GetCurrentUser?.();
		if (!client?.cm || !user?.strSteamID || !user.strAccountBalance) return;
		const balance = user.strAccountBalance.trim();
		if (!balance) return;

		const targets = Array.from(doc.querySelectorAll(selector)).filter((node) => {
			const hint = node.querySelector(`.${hintClass}`);
			if (node.textContent?.includes(balance)) return true;
			hint?.remove();
			return false;
		});
		if (!targets.length) return;

		const key = JSON.stringify([user.strSteamID, balance]);
		if (resolution?.key !== key || resolution.expires <= Date.now()) {
			resolution = {
				key,
				expires: Date.now() + 60_000,
				value: convertBalance(client, balance).catch((error: unknown) => {
					console.debug('[Steam Currency Converter] wallet conversion failed', error);
					return null;
				}),
			};
		}
		const request = resolution;
		const text = await request.value;
		const current = client.GetCurrentUser();
		if (request !== resolution || current.strSteamID !== user.strSteamID || current.strAccountBalance?.trim() !== balance) return;
		for (const node of targets) {
			const previous = node.querySelector(`.${hintClass}`);
			if (!node.isConnected || !node.textContent?.includes(balance)) continue;
			if (previous?.textContent === ` (≈ ${text})`) continue;
			previous?.remove();
			if (!text) continue;
			const hint = node.ownerDocument.createElement('span');
			hint.className = hintClass;
			hint.style.whiteSpace = 'nowrap';
			hint.textContent = ` (≈ ${text})`;
			node.append(hint);
		}
	};

	const observers = new Map<Popup, { observer: MutationObserver; schedule: () => void }>();
	walletSettingsChanged.addEventListener('change', () => {
		resolution = undefined;
		for (const { schedule } of observers.values()) schedule();
	});
	const watch = (popup: Popup) => {
		const target = popup.window;
		if (!target || target.closed || observers.has(popup)) return;
		const doc = target.document;
		let queued = false;
		const schedule = () => {
			if (queued) return;
			queued = true;
			window.setTimeout(() => {
				queued = false;
				if (target.closed || !observers.has(popup)) return;
				void refresh(doc).catch((error: unknown) => {
					console.debug('[Steam Currency Converter] wallet display update failed', error);
				});
			}, 50);
		};
		const observer = new MutationObserver((changes) => {
			const match = selector;
			for (const change of changes) {
				const element = change.target.nodeType === 1 ? change.target as Element : change.target.parentElement;
				if (element?.closest(match)) return schedule();
				for (const node of change.addedNodes) {
					if (node.nodeType !== 1) continue;
					const added = node as Element;
					if (added.matches(match) || added.querySelector(match)) return schedule();
				}
			}
		});
		observers.set(popup, { observer, schedule });
		observer.observe(doc, { subtree: true, childList: true, characterData: true });
		schedule();
	};

	const connect = (attempt = 0) => {
		const manager = (window as Window & { g_PopupManager?: PopupManager }).g_PopupManager;
		if (!manager) {
			if (attempt < 20) window.setTimeout(() => connect(attempt + 1), 250);
			return;
		}
		manager.AddPopupCreatedCallback(watch);
		manager.AddPopupDestroyedCallback((popup) => {
			observers.get(popup)?.observer.disconnect();
			observers.delete(popup);
		});
		for (const popup of manager.GetPopups()) watch(popup);
	};
	connect();
}
