/**
 * 会社名・氏名の文字列処理（検索と照合で共通に使う）。
 */

import { toHalfWidth } from './normalize';

/** 会社の種類を表す語（照合では無視する）。全角は NFKC で半角にそろえてから比べる */
const COMPANY_TYPE_WORDS =
  /株式会社|有限会社|合同会社|合資会社|合名会社|\(株\)|\(有\)|\(同\)|co\.,?ltd\.?|inc\.?|corp\.?|ltd\.?|llc/giu;

/** 会社名の手がかりになる語が入っているか（宛名の行が会社名かどうかの判断に使う） */
export const COMPANY_MARKER =
  /株式会社|有限会社|合同会社|合資会社|合名会社|[（(]株[）)]|[（(]有[）)]|[（(]同[）)]|㈱|㈲/u;

/** 照合用に文字列をそろえる（全角・半角、大文字・小文字、空白の違いを無視する） */
export function searchKey(text: string): string {
  return toHalfWidth(text).toLowerCase().replace(/\s+/gu, '');
}

/** 会社名を照合用にそろえる（「株式会社」などの語も無視する） */
export function companySearchKey(name: string): string {
  const key = toHalfWidth(name).toLowerCase().replace(COMPANY_TYPE_WORDS, '').replace(/\s+/gu, '');
  // 種類の語だけの名前（「株式会社」だけ）は、元の文字列で比べる
  return key === '' ? searchKey(name) : key;
}

/** 電話番号の検索で、最低限必要な数字の桁数（短すぎると、ほとんどの番号に一致してしまうため） */
export const MIN_PHONE_QUERY_DIGITS = 3;

/**
 * 電話番号を照合用にそろえる（数字だけにする。全角・半角、ハイフン・空白・括弧の違いを無視する）。
 * 国番号 +81 で始まる番号は、国内の形（先頭が 0）にそろえる。
 */
export function phoneDigits(text: string): string {
  const half = toHalfWidth(text).trim();
  const digits = half.replace(/\D/gu, '');
  if (!half.startsWith('+81')) return digits;
  // +81 (0)3-... のように、国番号のあとに (0) を書く場合もある
  const rest = digits.slice(2).replace(/^0/u, '');
  return rest === '' ? '' : `0${rest}`;
}

/**
 * 検索語が電話番号らしければ、照合用の数字を返す。そうでなければ空文字。
 * 数字と、電話番号に使う記号（ハイフン・空白・括弧・+）だけでできていて、数字が3桁以上あるものを電話番号とみなす
 */
export function phoneQueryKey(query: string): string {
  const half = toHalfWidth(query).trim();
  if (!/^[\d\s()+\-‐‑–—−ー－]+$/u.test(half)) return '';
  const digits = phoneDigits(half);
  return digits.length >= MIN_PHONE_QUERY_DIGITS ? digits : '';
}

/** 日本語の文字（漢字・ひらがな・カタカナ）を含むか */
export function hasJapanese(text: string): boolean {
  return /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text);
}
