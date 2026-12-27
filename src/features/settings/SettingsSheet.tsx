import { useEffect, useState, type ReactNode } from 'react';
import { Button, Segmented, Sheet, Spinner, Toggle } from '../../components/ui';
import { AI_MODELS, type AiConfig, type AiProvider } from '../../engine/ai';
import { offlineReady, warmModels } from '../../engine/faceLock';
import { useSettings } from '../../lib/settings';
import { uiStore, useSettingsOpen } from '../../lib/ui';
import { useT } from '../../strings';
import type { Lang } from '../../types';

export function SettingsSheet() {
  const t = useT();
  const open = useSettingsOpen();
  const [s, set] = useSettings();
  const [offline, setOffline] = useState<'yes' | 'no' | 'busy'>('no');
  const [used, setUsed] = useState('');
  useEffect(() => {
    if (!open) return;
    void offlineReady().then((v) => setOffline(v ? 'yes' : 'no'));
    void navigator.storage?.estimate?.().then((e) => setUsed(`${((e.usage ?? 0) / 1048576).toFixed(0)} MB`));
  }, [open]);
  const ai = (p: Partial<AiConfig>) => set({ ai: { ...s.ai, ...p } });
  return (
    <Sheet open={open} onClose={uiStore.closeSettings} title={t.settings}>
      <div className="flex flex-col gap-7 pt-1">
        <Block title={t.language}><Segmented<Lang> label={t.language} value={s.uiLang} options={[{ value: 'uk', label: 'Українська' }, { value: 'en', label: 'English' }]} onChange={(uiLang) => set({ uiLang })} /></Block>
        <Block title={t.camSection}><Toggle label={t.autoDeflare} hint={t.autoDeflareHint} checked={s.autoDeflare} onChange={(autoDeflare) => set({ autoDeflare })} /></Block>
        <Block title={t.offline}>
          <p className="text-[13px] text-zinc-300">{offline === 'yes' ? t.offlineReady : t.offlineNo}</p>
          {offline !== 'yes' && import.meta.env.PROD && <Button disabled={offline === 'busy'} onClick={() => { setOffline('busy'); void warmModels().then(offlineReady).then((v) => setOffline(v ? 'yes' : 'no')); }}>{offline === 'busy' && <Spinner />}{offline === 'busy' ? t.offlineLoading : t.offlineGet}</Button>}
          {used && <p className="tele text-xs text-zinc-400">{t.storageUsed}: {used}</p>}
        </Block>
        <Block title={t.aiSection}>
          <p className="text-[13px] text-zinc-300">{t.aiText}</p>
          <Segmented<AiProvider> label={t.provider} value={s.ai.provider} options={[{ value: 'openai', label: 'OpenAI' }, { value: 'fal', label: 'fal.ai' }, { value: 'custom', label: t.custom }]} onChange={(provider) => provider !== s.ai.provider && ai({ provider, model: '', key: s.ai.keys[provider] ?? '', keys: { ...s.ai.keys, [s.ai.provider]: s.ai.key, [provider]: undefined } })} />
          {s.ai.provider === 'custom' && <Field id="ai-url" label={t.url} value={s.ai.url} type="url" placeholder="https://my-proxy.example/inpaint" onChange={(url) => ai({ url: url.trim() })} />}
          <Field id="ai-key" label={t.apiKey} value={s.ai.key} type="password" onChange={(key) => ai({ key })} />
          <Field id="ai-model" label={t.model} value={s.ai.model} placeholder={AI_MODELS[s.ai.provider]} onChange={(model) => ai({ model: model.trim() })} />
          {s.ai.key && <Button variant="danger" onClick={() => ai({ key: '' })}>{t.removeKey}</Button>}
        </Block>
        <p className="tele text-center text-xs text-zinc-400">OpticLab {__APP_VERSION__} · {new Date(__BUILD_TIME__).toLocaleString(s.uiLang, { dateStyle: 'short', timeStyle: 'short' })} · <a className="inline-block py-3 underline" href={`${import.meta.env.BASE_URL}licenses.txt`} target="_blank" rel="noreferrer">{t.licenses}</a></p>
      </div>
    </Sheet>
  );
}
const Block = ({ title, children }: { title: string; children: ReactNode }) => <section className="flex flex-col gap-3"><h3 className="text-sm font-semibold">{title}</h3>{children}</section>;
function Field({ id, label, onChange, ...rest }: { id: string; label: string; value: string; type?: string; placeholder?: string; onChange: (v: string) => void }) {
  return (
    <label htmlFor={id} className="flex flex-col gap-1.5 text-[13px] text-zinc-300">
      {label}
      <input id={id} {...rest} autoComplete="off" autoCapitalize="off" spellCheck={false} onChange={(e) => onChange(e.target.value)} className="tele h-11 rounded-lg bg-zinc-900 px-3 text-base text-white outline-none placeholder:text-zinc-500 focus:ring-1 focus:ring-amber-400" />
    </label>
  );
}
