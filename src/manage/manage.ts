/**
 * 台帳の画面のスクリプト（ビルド後は dist/manage.js）。フェーズ2c。
 *
 * - 会社ごとに区切った連絡先の一覧と編集（氏名、会社名、部署・役職、電話番号）、1件ずつの削除。
 *   区切り方は会社名が同じなら1社（ドメインが違っても同じ区切り）。決まりは core の groupLedger
 * - 区切りの中で、ドメインごとの会社名・別名の登録。入力中の会社名は、そのドメインの人の会社名の欄に
 *   候補として薄く出す
 * - 薄く表示している候補（宛先欄の表示名・ドメインの会社名）を、入力欄に入れるボタン
 * - 会社ごとの一括保存（変更した項目がある連絡先・ドメインだけを保存する）
 * - 別の会社への移動（連絡先ごと：その人だけの会社名を付け替える。ドメインごと：ドメインの会社名を付け替える）
 * - CSV の書き出し・取り込み
 *
 * 台帳は background 側の IndexedDB にあるため、メッセージで読み書きを依頼する。
 * すべての記録の削除と、記録の有効・無効は、設定画面にある。
 * 外部には通信しない。CSV は、利用者が選んだファイルを端末の中で読むだけ。
 */

import { MAX_IMPORT_CHARACTERS, parseCsv, toCsv } from '../core/ledger/csv';
import {
  type ContactEdit,
  type LedgerGroup,
  cleanField,
  companyChoices,
  companyNameOf,
  companySearchKey,
  groupLedger,
  phoneMatches,
  phoneQueryKey,
  searchKey,
} from '../core/ledger/directory';
import type { CompanyRecord, ContactRecord } from '../core/ledger/ledger';
import { applyMessages, armButton, byId, dateOf, el } from '../pages/page';
import { type MessageKey, t } from '../shared/i18n';
import {
  deleteLedgerContact,
  importLedgerRows,
  listLedger,
  updateLedgerCompany,
  updateLedgerContact,
} from '../shared/ledger-client';
import type { LedgerSnapshot } from '../shared/messages';

/** 一度に画面へ出す件数の上限（多すぎると画面が重くなるため、絞り込みを促す） */
const MAX_ROWS = 200;

/** 別名の区切り（読点・カンマ） */
const ALIAS_SEPARATOR = /[、,，]/u;

let snapshot: LedgerSnapshot = { contacts: [], companies: [], ccPairs: [] };

/**
 * 手動で追加した会社名（まだ連絡先のいないもの）。台帳は会社をドメインか連絡先に付けて記録するので、
 * 連絡先のいない会社は保存しない。連絡先を移すと、その人の会社名として保存される
 */
let addedCompanies: string[] = [];

/** 会社を手動で追加する */
function addCompany(): void {
  const input = byId<HTMLInputElement>('newCompany');
  const name = cleanField(input.value);
  if (name === '') return;
  const key = companySearchKey(name);
  const exists = [...companyChoices(snapshot.contacts, snapshot.companies), ...addedCompanies].find(
    (choice) => companySearchKey(choice) === key,
  );
  if (exists !== undefined) {
    showStatus(t('manageCompanyExists', [exists]), true);
    return;
  }
  addedCompanies = [...addedCompanies, name];
  input.value = '';
  render();
  showStatus(t('manageCompanyAdded', [name]));
}

function showStatus(message: string, isError = false): void {
  const status = byId('status');
  status.textContent = message;
  status.classList.toggle('error', isError);
}

function fail(error: unknown): void {
  console.error('[gmail-send-guard] ledger page failed', error);
  showStatus(t('manageFailed'), true);
}

/** ラベル付きの入力欄を作る */
function field(labelKey: MessageKey, value: string, placeholder = ''): HTMLInputElement {
  const input = el('input');
  input.type = 'text';
  input.value = value;
  input.placeholder = placeholder;
  input.maxLength = 200;
  input.spellcheck = false;
  input.dataset.label = t(labelKey);
  return input;
}

function wrap(input: HTMLInputElement): HTMLLabelElement {
  const label = el('label');
  label.append(el('span', undefined, input.dataset.label ?? ''), input);
  return label;
}

function button(text: string, className = 'small'): HTMLButtonElement {
  const element = el('button', className, text);
  element.type = 'button';
  return element;
}

/** 移動先を選ぶ欄。先頭は案内の項目（値は空）。項目の文字は textContent で入れる */
function moveSelect(
  promptKey: MessageKey,
  choices: readonly { readonly value: string; readonly label: string }[],
): HTMLSelectElement {
  const select = el('select', 'small');
  select.setAttribute('aria-label', t(promptKey));
  const first = el('option', undefined, t(promptKey));
  first.value = '';
  select.append(first);
  for (const choice of choices) {
    const option = el('option', undefined, choice.label);
    option.value = choice.value;
    select.append(option);
  }
  return select;
}

/** 入力の変化を、カードの一括保存ボタンに知らせる（値をコードで入れた場合は input が起きないため） */
function notifyInput(input: HTMLInputElement): void {
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

/** 保存の対象になる、画面の中の1件（ドメイン、または連絡先） */
interface Editable {
  /** 読み込んだときから変わったか */
  dirty(): boolean;
  /** いまの入力を保存する */
  save(): Promise<void>;
}

/** 連絡先1件の行の状態 */
interface ContactRow extends Editable {
  readonly element: HTMLElement;
  readonly contact: ContactRecord;
  /** ドメインの会社名（入力中のものを含む）を、会社名の欄の候補にする */
  suggestCompany(name: string): void;
}

/** ドメイン1件の、会社名・別名の登録欄 */
function domainBlock(
  companyKey: string,
  company: CompanyRecord | undefined,
  choices: readonly string[],
  rows: readonly ContactRow[],
): { element: HTMLElement; editable: Editable } {
  const block = el('div', 'group-company');
  block.append(el('span', 'data soft', companyKey));
  const originalName = company?.name ?? '';
  const originalAliases = (company?.aliases ?? []).join('、');
  const name = field('manageCompanyName', originalName);
  const aliases = field('manageAliases', originalAliases);
  const fields = el('div', 'fields');
  fields.append(wrap(name), wrap(aliases));
  block.append(fields);

  // 入力中の会社名を、このドメインの人の会社名の欄に候補として出す
  const members = rows.filter((row) => row.contact.companyKey === companyKey);
  name.addEventListener('input', () => {
    for (const row of members) row.suggestCompany(name.value.trim());
  });

  const editable: Editable = {
    dirty: () => name.value.trim() !== originalName || aliases.value.trim() !== originalAliases,
    save: () =>
      updateLedgerCompany(companyKey, {
        name: name.value,
        aliases: aliases.value.split(ALIAS_SEPARATOR),
      }),
  };

  const save = button(t('manageSave'));
  save.addEventListener('click', () => {
    editable
      .save()
      .then(() => reload(t('manageSaved')))
      .catch(fail);
  });

  // ドメインごと既存の会社にまとめる（ドメインの会社名を、選んだ会社名にする）
  const ownKey = companySearchKey(originalName);
  const targets = choices.filter(
    (choice) => originalName === '' || companySearchKey(choice) !== ownKey,
  );
  const actions = el('div', 'row-actions');
  actions.append(save);
  if (targets.length > 0) {
    const merge = moveSelect(
      'manageMerge',
      targets.map((choice) => ({ value: choice, label: choice })),
    );
    merge.addEventListener('change', () => {
      const target = merge.value;
      if (target === '') return;
      updateLedgerCompany(companyKey, {
        name: target,
        aliases: aliases.value.split(ALIAS_SEPARATOR),
      })
        .then(() => reload(t('manageMoved', [target])))
        .catch(fail);
    });
    actions.append(merge);
  }
  block.append(actions);
  return { element: block, editable };
}

/** 連絡先1件の行（編集・候補の反映・移動・削除） */
function contactRow(
  contact: ContactRecord,
  companies: ReadonlyMap<string, CompanyRecord>,
  group: LedgerGroup,
  choices: readonly string[],
): ContactRow {
  const row = el('div', 'row');
  const head = el('div', 'row-head');
  head.append(
    el('span', 'data', contact.address),
    el('span', 'badge', t(contact.confirmed === true ? 'manageBadgeConfirmed' : 'manageBadgeAuto')),
    el('span', 'soft', t('manageLastAt', [dateOf(contact.lastAt)])),
  );
  row.append(head);

  const original: Required<ContactEdit> = {
    name: contact.name ?? '',
    companyName: contact.companyName ?? '',
    department: contact.department ?? '',
    title: contact.title ?? '',
    phone: contact.phone ?? '',
    mobile: contact.mobile ?? '',
  };
  const name = field('manageName', original.name, contact.displayName ?? '');
  // 連絡先ごとの会社名が無いときは、ドメインに付けた会社名を薄く表示する
  const domainCompany = companies.get(contact.companyKey)?.name ?? '';
  const company = field('manageOwnCompany', original.companyName, domainCompany);
  const department = field('manageDepartment', original.department);
  const title = field('manageFieldTitle', original.title);
  const phone = field('managePhone', original.phone);
  const mobile = field('manageMobile', original.mobile);
  const fields = el('div', 'fields');
  fields.append(
    wrap(name),
    wrap(company),
    wrap(department),
    wrap(title),
    wrap(phone),
    wrap(mobile),
  );
  row.append(fields);

  const current = (): Required<ContactEdit> => ({
    name: name.value,
    companyName: company.value,
    department: department.value,
    title: title.value,
    phone: phone.value,
    mobile: mobile.value,
  });
  const dirty = (): boolean => {
    const now = current();
    return (Object.keys(original) as (keyof ContactEdit)[]).some(
      (key) => now[key].trim() !== original[key],
    );
  };
  const saveWith = (edit: ContactEdit): Promise<void> =>
    updateLedgerContact(contact.address, edit).then(() => undefined);

  const save = button(t('manageSave'));
  save.addEventListener('click', () => {
    saveWith(current())
      .then(() => reload(t('manageSaved')))
      .catch(fail);
  });

  // 薄く表示している候補（宛先欄の表示名、ドメインの会社名）を、空の欄に入れる。
  // 保存はしない（候補は推測なので、利用者が確かめてから「保存」を押す）
  const suggest = button(t('manageSuggest'));
  const refreshSuggest = (): void => {
    const usable = [name, company].filter((input) => input.placeholder !== '');
    suggest.hidden = usable.length === 0;
    suggest.disabled = !usable.some((input) => input.value.trim() === '');
  };
  suggest.addEventListener('click', () => {
    for (const input of [name, company]) {
      if (input.placeholder !== '' && input.value.trim() === '') {
        input.value = input.placeholder;
        notifyInput(input);
      }
    }
    showStatus(t('manageSuggested'));
    save.focus();
  });
  name.addEventListener('input', refreshSuggest);
  company.addEventListener('input', refreshSuggest);
  refreshSuggest();

  const actions = el('div', 'row-actions');
  actions.append(save, suggest);

  // 別の会社へ移動する（この人だけの会社名を付け替える）。
  // 移動先がドメインの会社名と同じなら、この人だけの会社名は消して、ドメインの会社名に従わせる
  const groupKey = group.kind === 'named' ? companySearchKey(group.label) : undefined;
  const targets = choices
    .filter((choice) => companySearchKey(choice) !== groupKey)
    .map((choice) => ({ value: choice, label: choice }));
  const hasOwn = original.companyName !== '';
  const options = hasOwn ? [{ value: '\u0000', label: t('manageMoveBack') }, ...targets] : targets;
  if (options.length > 0) {
    const move = moveSelect('manageMove', options);
    move.addEventListener('change', () => {
      const target = move.value;
      if (target === '') return;
      const back = target === '\u0000';
      const followsDomain =
        back ||
        (domainCompany !== '' && companySearchKey(target) === companySearchKey(domainCompany));
      const label = back ? domainCompany || contact.companyKey : target;
      // ほかの欄で入力中の内容も、移動と一緒に保存する
      saveWith({ ...current(), companyName: followsDomain ? '' : target })
        .then(() => reload(t('manageMoved', [label])))
        .catch(fail);
    });
    actions.append(move);
  }

  const remove = el('button', 'small danger');
  remove.type = 'button';
  armButton(remove, t('manageDelete'), t('manageDeleteConfirm'), () => {
    deleteLedgerContact(contact.address)
      .then(() => reload(t('manageDeleted')))
      .catch(fail);
  });
  actions.append(remove);
  row.append(actions);

  return {
    element: row,
    contact,
    dirty,
    save: () => saveWith(current()),
    suggestCompany: (value) => {
      // この人だけの会社名を持つ人は、ドメインの会社名に従わないので候補を変えない
      if (contact.companyName !== undefined && contact.companyName !== '') return;
      company.placeholder = value;
      refreshSuggest();
    },
  };
}

/** 会社1つ分のカード。見出し（会社名・ドメイン・件数・一括保存）、ドメインの登録欄、連絡先 */
function groupCard(
  group: LedgerGroup,
  companies: ReadonlyMap<string, CompanyRecord>,
  choices: readonly string[],
): HTMLElement {
  const card = el('section', 'card group');
  const head = el('div', 'group-head');
  const title =
    group.kind === 'named'
      ? group.label
      : group.kind === 'freemail'
        ? t('manageFreemail')
        : t('manageNoCompanyName');
  head.append(el('h2', group.kind === 'domain' ? 'unnamed' : undefined, title));
  head.append(el('span', 'badge', t('manageCount', [String(group.contacts.length)])));

  // 手動で追加した、まだ連絡先のいない会社（この画面の中だけにある）
  if (group.contacts.length === 0) {
    const cancel = button(t('manageDelete'), 'small danger');
    cancel.addEventListener('click', () => {
      const key = companySearchKey(group.label);
      addedCompanies = addedCompanies.filter((name) => companySearchKey(name) !== key);
      render();
    });
    head.append(cancel);
    card.append(head, el('p', 'help', t('manageEmptyCompany')));
    return card;
  }

  const saveAll = button(t('manageSaveGroup'), 'small primary');
  head.append(saveAll);
  card.append(head);

  const rows = group.contacts.map((contact) => contactRow(contact, companies, group, choices));
  const editables: Editable[] = [];
  for (const domain of group.domains) {
    const block = domainBlock(domain, companies.get(domain), choices, rows);
    card.append(block.element);
    editables.push(block.editable);
  }
  editables.push(...rows);

  const list = el('div', 'group-contacts');
  list.append(...rows.map((row) => row.element));
  card.append(list);

  // 一括保存：変更した項目がある連絡先・ドメインだけを保存する
  // （触っていない連絡先まで保存すると、自動の記録が「確定」になってしまうため）
  const refreshSaveAll = (): void => {
    saveAll.disabled = !editables.some((editable) => editable.dirty());
  };
  card.addEventListener('input', refreshSaveAll);
  refreshSaveAll();
  saveAll.addEventListener('click', () => {
    const targets = editables.filter((editable) => editable.dirty());
    if (targets.length === 0) return;
    saveAll.disabled = true;
    (async () => {
      // ドメイン（会社名）を先に保存してから、連絡先を保存する
      for (const target of targets) await target.save();
      await reload(t('manageSavedCount', [String(targets.length)]));
    })().catch(fail);
  });
  return card;
}

/** 絞り込みの語に一致する連絡先か */
function matches(
  contact: ContactRecord,
  companies: ReadonlyMap<string, CompanyRecord>,
  key: string,
  companyKey: string,
  phoneKey: string,
): boolean {
  if (key === '') return true;
  if (phoneMatches(phoneKey, contact.phone, contact.mobile)) return true;
  const company = companies.get(contact.companyKey);
  const names = [companyNameOf(contact, companies) ?? '', ...(company?.aliases ?? [])];
  return (
    contact.address.includes(key) ||
    searchKey(contact.name ?? '').includes(key) ||
    searchKey(contact.displayName ?? '').includes(key) ||
    searchKey(contact.department ?? '').includes(key) ||
    names.some((name) => name !== '' && companySearchKey(name).includes(companyKey))
  );
}

function render(): void {
  const query = byId<HTMLInputElement>('filter').value;
  const key = searchKey(query);
  const companyKey = companySearchKey(query);
  const phoneKey = phoneQueryKey(query);
  const companies = new Map(snapshot.companies.map((company) => [company.companyKey, company]));

  const contacts = snapshot.contacts
    .filter((contact) => matches(contact, companies, key, companyKey, phoneKey))
    .sort((a, b) => b.lastAt.localeCompare(a.lastAt) || a.address.localeCompare(b.address));
  const shown = contacts.slice(0, MAX_ROWS);

  // 会社ごとに区切る。並びは、最近やりとりした連絡先がいる区切りから
  // （連絡先は最近の順に並べてあるので、最初に出てきた順がそのまま区切りの順になる）
  const saved = companyChoices(snapshot.contacts, snapshot.companies);
  // 手動で追加した会社は、台帳に同じ名前の会社ができたら（連絡先を移したら）一覧から外す
  const savedKeys = new Set(saved.map(companySearchKey));
  addedCompanies = addedCompanies.filter((name) => !savedKeys.has(companySearchKey(name)));
  const choices = [...saved, ...addedCompanies].sort((a, b) => a.localeCompare(b, 'ja'));

  // 連絡先のいない、追加したばかりの会社を先頭に出す（移動先として目に入るように）
  const empty: LedgerGroup[] = addedCompanies.map((name) => ({
    id: `added:${companySearchKey(name)}`,
    kind: 'named',
    label: name,
    domains: [],
    contacts: [],
  }));
  byId('groups').replaceChildren(
    ...[...empty, ...groupLedger(shown, companies)].map((group) =>
      groupCard(group, companies, choices),
    ),
  );

  const summary = byId('summary');
  if (snapshot.contacts.length === 0) summary.textContent = t('manageEmpty');
  else if (contacts.length === 0) summary.textContent = t('manageNoMatch');
  else if (contacts.length > shown.length) {
    summary.textContent = t('manageTruncated', [String(shown.length), String(contacts.length)]);
  } else summary.textContent = t('manageCount', [String(contacts.length)]);
}

async function reload(message = ''): Promise<void> {
  snapshot = await listLedger();
  render();
  showStatus(message);
}

/** CSV を書き出す（端末の中でファイルを作って保存するだけで、外部には送らない） */
function exportCsv(): void {
  const csv = toCsv(snapshot.contacts, snapshot.companies);
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = el('a');
  link.href = url;
  link.download = `send-check-contacts-${dateOf(new Date().toISOString())}.csv`;
  link.click();
  URL.revokeObjectURL(url);
  showStatus(t('manageExported', [String(snapshot.contacts.length)]));
}

async function importCsv(file: File): Promise<void> {
  // 文字数の上限の前に、ファイルの大きさでも確かめる（UTF-8 は1文字が最大4バイト）
  if (file.size > MAX_IMPORT_CHARACTERS * 4) {
    showStatus(t('manageImportTooLarge'), true);
    return;
  }
  const parsed = parseCsv(await file.text());
  if (!parsed.ok) {
    showStatus(
      t(parsed.reason === 'noHeader' ? 'manageImportNoHeader' : 'manageImportTooLarge'),
      true,
    );
    return;
  }
  const result = await importLedgerRows(parsed.rows);
  await reload(
    t('manageImported', [String(result.added), String(result.updated), String(parsed.skipped)]),
  );
}

function init(): void {
  applyMessages('manageTitle');
  byId('export').addEventListener('click', exportCsv);
  const fileInput = byId<HTMLInputElement>('importFile');
  byId('import').addEventListener('click', () => {
    fileInput.click();
  });
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    // 同じファイルをもう一度選べるように、選択を空に戻す
    fileInput.value = '';
    if (file === undefined) return;
    importCsv(file).catch(fail);
  });
  byId('filter').addEventListener('input', render);
  byId('addCompany').addEventListener('click', addCompany);
  byId('newCompany').addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing) addCompany();
  });
  reload().catch(fail);
}

document.addEventListener('DOMContentLoaded', init);
