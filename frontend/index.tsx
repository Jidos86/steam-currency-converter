/**
 * Steam Currency Converter — settings panel.
 *
 * Settings live in the Lua backend (millennium.config). The panel and webkit
 * module both read them via the `get_settings` callable.
 */
import { DialogBodyText, Dropdown, Field, IconsModule, callable, definePlugin, sleep } from '@steambrew/client';
import { useEffect, useState } from 'react';
import { FREEDOM_BANK_CURRENCIES } from '../shared/exchange-rates';
import { renderWallet, walletSettingsChanged } from './wallet-balance';

/** @ffi */
export const walletHooks = { render: renderWallet };

const DEFAULT_TARGET = 'RUB';

/** Every Steam wallet currency, usable as a conversion target. Sorted by country. */
const TARGET_CURRENCIES: { code: string; country: string }[] = [
	{ code: 'ARS', country: 'Argentina' },
	{ code: 'AUD', country: 'Australia' },
	{ code: 'BYN', country: 'Belarus' },
	{ code: 'BRL', country: 'Brazil' },
	{ code: 'CAD', country: 'Canada' },
	{ code: 'CLP', country: 'Chile' },
	{ code: 'CNY', country: 'China' },
	{ code: 'COP', country: 'Colombia' },
	{ code: 'CRC', country: 'Costa Rica' },
	{ code: 'EUR', country: 'Eurozone' },
	{ code: 'HKD', country: 'Hong Kong' },
	{ code: 'INR', country: 'India' },
	{ code: 'IDR', country: 'Indonesia' },
	{ code: 'ILS', country: 'Israel' },
	{ code: 'JPY', country: 'Japan' },
	{ code: 'KZT', country: 'Kazakhstan' },
	{ code: 'KWD', country: 'Kuwait' },
	{ code: 'KGS', country: 'Kyrgyzstan' },
	{ code: 'MYR', country: 'Malaysia' },
	{ code: 'MXN', country: 'Mexico' },
	{ code: 'NZD', country: 'New Zealand' },
	{ code: 'NOK', country: 'Norway' },
	{ code: 'PEN', country: 'Peru' },
	{ code: 'PHP', country: 'Philippines' },
	{ code: 'PLN', country: 'Poland' },
	{ code: 'QAR', country: 'Qatar' },
	{ code: 'RUB', country: 'Russia' },
	{ code: 'SAR', country: 'Saudi Arabia' },
	{ code: 'SGD', country: 'Singapore' },
	{ code: 'ZAR', country: 'South Africa' },
	{ code: 'KRW', country: 'South Korea' },
	{ code: 'SEK', country: 'Sweden' },
	{ code: 'CHF', country: 'Switzerland' },
	{ code: 'TWD', country: 'Taiwan' },
	{ code: 'TJS', country: 'Tajikistan' },
	{ code: 'THB', country: 'Thailand' },
	{ code: 'TRY', country: 'Türkiye' },
	{ code: 'AED', country: 'United Arab Emirates' },
	{ code: 'GBP', country: 'United Kingdom' },
	{ code: 'USD', country: 'United States' },
	{ code: 'UAH', country: 'Ukraine' },
	{ code: 'UYU', country: 'Uruguay' },
	{ code: 'UZS', country: 'Uzbekistan' },
	{ code: 'VND', country: 'Vietnam' },
].sort((a, b) => a.country.localeCompare(b.country));

const ALL_OPTIONS = TARGET_CURRENCIES.map((c) => ({ data: c.code, label: `${c.country} (${c.code})` }));
const FREEDOM_OPTIONS = TARGET_CURRENCIES.filter((c) => FREEDOM_BANK_CURRENCIES.has(c.code)).map((c) => ({
	data: c.code,
	label: `${c.country} (${c.code})`,
}));
const KNOWN_CODES = new Set(TARGET_CURRENCIES.map((c) => c.code));

const getSettings = callable<[], string>('get_settings');
const setTargetCurrency = callable<[{ currency: string }], string>('set_target_currency');
const setRateSource = callable<[{ source: string }], string>('set_rate_source');
const SOURCE_OPTIONS = [
	{ data: 'currency_api', label: 'Currency API' },
	{ data: 'freedom_bank', label: 'Freedom Bank' },
];

const SettingsContent = () => {
	// null = still loading the saved value from the backend.
	const [selected, setSelected] = useState<string | null>(null);
	const [source, setSource] = useState<string | null>(null);
	const [savingSource, setSavingSource] = useState(false);
	const [sourceSaveFailed, setSourceSaveFailed] = useState(false);

	useEffect(() => {
		let cancelled = false;
		void (async () => {
			for (let attempt = 0; attempt < 6 && !cancelled; attempt++) {
				try {
					const settings = JSON.parse(await getSettings());
					const target = settings?.target_currency;
					const code = typeof target === 'string' ? target.toUpperCase() : '';
					const nextSource = settings?.rate_source === 'freedom_bank' ? 'freedom_bank' : 'currency_api';
					let nextSelected = KNOWN_CODES.has(code) ? code : DEFAULT_TARGET;
					if (nextSource === 'freedom_bank' && !FREEDOM_BANK_CURRENCIES.has(nextSelected)) {
						nextSelected = DEFAULT_TARGET;
						void setTargetCurrency({ currency: nextSelected }).catch(() => {
							/* non-fatal */
						});
					}
					if (!cancelled) {
						setSelected(nextSelected);
						setSource(nextSource);
					}
					return;
				} catch {
					await sleep(500);
				}
			}
			if (!cancelled) {
				setSelected(DEFAULT_TARGET);
				setSource('currency_api');
			}
		})();
		return () => {
			cancelled = true;
		};
	}, []);

	const [savingTarget, setSavingTarget] = useState(false);
	const [targetSaveFailed, setTargetSaveFailed] = useState(false);
	const handleChange = async (code: string) => {
		const allowed = source === 'freedom_bank' ? FREEDOM_BANK_CURRENCIES : KNOWN_CODES;
		if (savingTarget || code === selected || !allowed.has(code)) return;
		setSavingTarget(true);
		setTargetSaveFailed(false);
		try {
			const saved = JSON.parse(await setTargetCurrency({ currency: code }));
			if (saved?.target_currency !== code) throw new Error('Target currency was not saved');
			setSelected(code);
			walletSettingsChanged.dispatchEvent(new Event('change'));
		} catch (error) {
			console.error('[Steam Currency Converter] failed to save target currency', error);
			setTargetSaveFailed(true);
		} finally {
			setSavingTarget(false);
		}
	};

	const handleSourceChange = async (value: string) => {
		if (savingSource || value === source || !SOURCE_OPTIONS.some((option) => option.data === value)) return;
		const previous = source;
		setSource(value);
		setSavingSource(true);
		setSourceSaveFailed(false);
		try {
			const saved = JSON.parse(await setRateSource({ source: value }));
			if (saved?.rate_source !== value) throw new Error('Rate source was not saved');
			if (value === 'freedom_bank' && selected && !FREEDOM_BANK_CURRENCIES.has(selected)) {
				const fallbackSaved = JSON.parse(await setTargetCurrency({ currency: DEFAULT_TARGET }));
				if (fallbackSaved?.target_currency === DEFAULT_TARGET) {
					setSelected(DEFAULT_TARGET);
				}
			}
			walletSettingsChanged.dispatchEvent(new Event('change'));
		} catch (error) {
			console.error('[Steam Currency Converter] failed to save rate source', error);
			setSource(previous);
			setSourceSaveFailed(true);
		} finally {
			setSavingSource(false);
		}
	};

	const isFreedomBank = source === 'freedom_bank';
	const targetOptions = isFreedomBank ? FREEDOM_OPTIONS : ALL_OPTIONS;

	return (
		<>
			<Field
				label="Preferred exchange rate source"
				description="Uses Currency API as fallback if Freedom Bank is unavailable or does not quote your Steam wallet currency."
				icon={<IconsModule.Settings />}
				childrenLayout="below"
			>
				{source !== null && (
					<Dropdown
						rgOptions={SOURCE_OPTIONS}
						selectedOption={source}
						disabled={savingSource}
						onChange={(option) => void handleSourceChange(String(option.data))}
					/>
				)}
				{sourceSaveFailed && <DialogBodyText role="alert">Could not save the exchange rate source.</DialogBodyText>}
			</Field>
			<Field
				label="Target currency"
				description={
					isFreedomBank
						? 'Showing currencies supported by Freedom Bank (mobile in-app rates).'
						: 'Currency to show an approximate price in, next to the original Steam price.'
				}
				childrenLayout="below"
				bottomSeparator="none"
			>
				{selected !== null && (
					<Dropdown
						rgOptions={targetOptions}
						selectedOption={selected}
						disabled={savingTarget || savingSource}
						onChange={(option) => void handleChange(String(option.data))}
					/>
				)}
				{targetSaveFailed && <DialogBodyText role="alert">Could not save the target currency.</DialogBodyText>}
			</Field>
		</>
	);
};

export default definePlugin(() => ({
	title: 'Steam Currency Converter',
	icon: <IconsModule.Settings />,
	content: <SettingsContent />,
}));
