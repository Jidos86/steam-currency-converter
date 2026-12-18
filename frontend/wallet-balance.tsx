import { callable, findModuleExport } from '@steambrew/client';
import { useEffect, useState, type ReactNode } from 'react';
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
const setWalletCurrency = callable<[{ currency: string }], string>('set_wallet_currency');
const service = findModuleExport(
	(value) => typeof value?.GetClientWalletDetails === 'function',
) as WalletService | undefined;

async function convertBalance(client: SteamClientState, balance: string): Promise<string | null> {
	const getWallet = (window as Window & { sccGetClientWalletDetails?: WalletService['GetClientWalletDetails'] })
		.sccGetClientWalletDetails ?? service?.GetClientWalletDetails.bind(service);
	if (!getWallet) return null;

	const transport = client.cm.GetServiceTransport();
	const [settingsJson, wallet] = await Promise.all([
		getSettings(),
		getWallet(transport, {}),
	]);
	if (!wallet.BSuccess()) return null;
	const currency = findCurrencyById(wallet.Body().currency_code())?.abbr;
	const settings = safeParseJSON<{ target_currency?: string; rate_source?: string; wallet_currency?: string }>(settingsJson);
	if (currency && settings?.wallet_currency?.toUpperCase() !== currency) {
		void setWalletCurrency({ currency }).catch(() => {
			/* non-fatal */
		});
	}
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

export const walletSettingsChanged = new EventTarget();
let cached: { key: string; expires: number; result: Promise<string | null> } | undefined;

walletSettingsChanged.addEventListener('change', () => { cached = undefined; });

function ConvertedBalance({ client, balance, cacheKey }: {
	client: SteamClientState;
	balance: string;
	cacheKey: string;
}) {
	const [text, setText] = useState<string | null>(null);
	useEffect(() => {
		if (cached?.key !== cacheKey || cached.expires <= Date.now()) {
			cached = {
				key: cacheKey,
				expires: Date.now() + 60_000,
				result: convertBalance(client, balance).catch((error: unknown) => {
					console.debug('[Steam Currency Converter] wallet conversion failed', error);
					return null;
				}),
			};
		}
		let active = true;
		void cached.result.then((value) => { if (active) setText(value); });
		return () => { active = false; };
	}, [client, balance, cacheKey]);
	return text ? ` (≈ ${text})` : null;
}

function WalletBalance({ original }: { original: ReactNode }) {
	const [revision, setRevision] = useState(0);
	useEffect(() => {
		const refresh = () => setRevision((value) => value + 1);
		walletSettingsChanged.addEventListener('change', refresh);
		return () => walletSettingsChanged.removeEventListener('change', refresh);
	}, []);

	const client = window.App as (typeof window.App & SteamClientState) | undefined;
	const user = client?.GetCurrentUser?.();
	const balance = user?.strAccountBalance?.trim();
	if (!client?.cm || !user?.strSteamID || !balance) return original;
	const cacheKey = JSON.stringify([user.strSteamID, balance]);
	return <>{original}<ConvertedBalance key={`${cacheKey}:${revision}`} client={client} balance={balance} cacheKey={cacheKey} /></>;
}

export function renderWallet(original: ReactNode) {
	return <WalletBalance original={original} />;
}
