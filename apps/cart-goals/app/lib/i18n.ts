/* eslint-disable @typescript-eslint/no-explicit-any -- untyped Admin API JSON and web-component elements */
import { useRouteLoaderData } from "react-router";
import en, { type Messages } from "../locales/en";
import es from "../locales/es";
import pt from "../locales/pt";

export const LOCALES = { en, es, pt } as const;
export type Locale = keyof typeof LOCALES;

/** Shopify passes the admin user's locale ("es", "pt-BR", "en-US"...) as ?locale= */
export function normalizeLocale(raw: string | null | undefined): Locale {
  const l = (raw ?? "").toLowerCase();
  if (l.startsWith("es")) return "es";
  if (l.startsWith("pt")) return "pt";
  return "en";
}

type Vars = Record<string, string | number>;

function lookup(dict: Messages, key: string): string | undefined {
  return key.split(".").reduce<any>((o, k) => (o == null ? o : o[k]), dict);
}

export function translate(locale: Locale, key: string, vars?: Vars): string {
  const msg = lookup(LOCALES[locale], key) ?? lookup(en, key) ?? key;
  if (typeof msg !== "string") return key;
  return vars ? msg.replace(/\{(\w+)\}/g, (_, k) => (k in vars ? String(vars[k]) : `{${k}}`)) : msg;
}

export interface AppContextData {
  locale: Locale;
  currencyCode: string;
}

/** Locale and shop currency, provided by the `routes/app` loader. */
export function useAppContext(): AppContextData & { shop: string } {
  const data = useRouteLoaderData("routes/app") as AppContextData | undefined;
  return { locale: data?.locale ?? "en", currencyCode: data?.currencyCode ?? "USD", shop: (data as { shop?: string } | undefined)?.shop ?? "" };
}

export function useT() {
  const { locale } = useAppContext();
  return (key: string, vars?: Vars) => translate(locale, key, vars);
}
