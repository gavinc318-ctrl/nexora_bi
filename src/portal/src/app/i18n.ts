// The interface's fixed texts (DD-102 item three): i18next language files, Arabic and English. Not here: metric
// names, dimension member names and report titles (the service returns them in the asked language), and the texts
// of Ant Design's own components (its language pack, switched together with this).
//
// The chosen language is remembered per browser (localStorage, a convenience only: without it the browser's
// language decides, then English).
import i18next from 'i18next'
import { initReactI18next } from 'react-i18next'
import dayjs from 'dayjs'
import arDayjs from 'dayjs/locale/ar'
import enUS from 'antd/es/locale/en_US'
import arEG from 'antd/es/locale/ar_EG'
import type { Locale } from 'antd/es/locale'
// The ES module paths: antd/locale/* is the CommonJS build, whose default export arrives wrapped in a second
// "default" through the bundler, and Ant Design then silently falls back to English texts (found 2026-11-29)
import type { Lang } from '../lib/types'
import ar from '../locales/ar.json'
import en from '../locales/en.json'

const KEY = 'oss911.lang'

// Arabic dates in the date picker. Ant Design maps its "ar_EG" to dayjs's "ar" locale, which is re-registered here
// with two changes: weeks start on Sunday (the reports' calendar, LD-02 chapter 6; dayjs's Arabic starts on
// Saturday), and without preparse / postformat, which would turn digits into Eastern Arabic ones if the plugin that
// applies them were ever loaded (LD-05 3.3: Western Arabic digits). Short weekday names for the calendar header:
// the Ant Design pack gives the full names, which run together in narrow columns.
const { preparse: _p, postformat: _f, ...arBase } = arDayjs as typeof arDayjs & { preparse?: unknown; postformat?: unknown }
dayjs.locale({ ...arBase, weekStart: 0 } as typeof arDayjs, undefined, true)
dayjs.locale('en')

const antdAr: Locale = {
  ...arEG,
  DatePicker: arEG.DatePicker && {
    ...arEG.DatePicker,
    lang: { ...arEG.DatePicker.lang, shortWeekDays: ['أحد', 'إثنين', 'ثلاثاء', 'أربعاء', 'خميس', 'جمعة', 'سبت'] },
  },
}

export const ANTD_LOCALE: Record<Lang, Locale> = { ar: antdAr, en: enUS }

export function initialLang(): Lang {
  try {
    const saved = window.localStorage.getItem(KEY)
    if (saved === 'ar' || saved === 'en') return saved
  } catch {
    // storage unavailable: fall through
  }
  return navigator.language.toLowerCase().startsWith('ar') ? 'ar' : 'en'
}

export function rememberLang(lang: Lang): void {
  try {
    window.localStorage.setItem(KEY, lang)
  } catch {
    // a convenience only
  }
}

/** The document's language and direction follow the interface language. */
export function applyLang(lang: Lang): void {
  document.documentElement.lang = lang
  document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr'
  dayjs.locale(lang)
  void i18next.changeLanguage(lang)
}

export function initI18n(lang: Lang): void {
  void i18next.use(initReactI18next).init({
    resources: { ar: { translation: ar }, en: { translation: en } },
    lng: lang,
    fallbackLng: 'en',
    interpolation: { escapeValue: false },
    returnNull: false,
  })
  applyLang(lang)
}
