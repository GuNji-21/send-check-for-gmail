import { describe, expect, it } from 'vitest';
import {
  FREEMAIL_GROUP_ID,
  buildDirectory,
  companyChoices,
  groupIdOf,
  groupLedger,
  phoneMatches,
  phoneQueryKey,
  searchDirectory,
} from '../../src/core/ledger/directory';
import type { CompanyRecord, ContactRecord } from '../../src/core/ledger/ledger';
import { phoneDigits } from '../../src/core/text/company';

const AT = '2026-11-20T10:00:00.000Z';

function contact(address: string, extra: Partial<ContactRecord> = {}): ContactRecord {
  const domain = address.split('@')[1] ?? '';
  return {
    address,
    companyKey: domain === 'gmail.com' ? address : domain,
    toCount: 1,
    ccCount: 0,
    lastAt: AT,
    ...extra,
  };
}

function companyMap(records: readonly CompanyRecord[]): Map<string, CompanyRecord> {
  return new Map(records.map((record) => [record.companyKey, record]));
}

const companies: CompanyRecord[] = [
  { companyKey: 'alpha.example', lastAt: AT, name: 'アルファ商事株式会社' },
  { companyKey: 'alpha-group.example', lastAt: AT, name: 'アルファ商事' },
  { companyKey: 'beta.example', lastAt: AT },
];

describe('groupLedger', () => {
  it('会社名が同じなら、ドメインが違っても1つの区切りにまとめる', () => {
    const groups = groupLedger(
      [contact('a@alpha.example'), contact('b@alpha-group.example')],
      companyMap(companies),
    );
    expect(groups).toHaveLength(1);
    expect(groups[0]?.kind).toBe('named');
    expect(groups[0]?.label).toBe('アルファ商事株式会社');
    expect(groups[0]?.domains).toEqual(['alpha-group.example', 'alpha.example']);
    expect(groups[0]?.contacts.map((c) => c.address)).toEqual([
      'a@alpha.example',
      'b@alpha-group.example',
    ]);
  });

  it('会社名の無いドメインは、ドメインごとの区切りにする', () => {
    const groups = groupLedger(
      [contact('a@beta.example'), contact('b@gamma.example'), contact('c@beta.example')],
      companyMap(companies),
    );
    expect(groups.map((g) => [g.kind, g.label, g.contacts.length])).toEqual([
      ['domain', 'beta.example', 2],
      ['domain', 'gamma.example', 1],
    ]);
  });

  it('会社名の無いフリーメールの相手は、1つの区切りにまとめる', () => {
    const groups = groupLedger(
      [contact('x@gmail.com'), contact('y@gmail.com')],
      companyMap(companies),
    );
    expect(groups).toHaveLength(1);
    expect(groups[0]?.id).toBe(FREEMAIL_GROUP_ID);
    expect(groups[0]?.domains).toEqual([]);
  });

  it('その人だけの会社名を持つ人は、その会社の区切りに入り、ドメインの登録欄は出さない', () => {
    const moved = contact('m@beta.example', { companyName: 'アルファ商事株式会社' });
    const freemail = contact('f@gmail.com', { companyName: 'アルファ商事株式会社' });
    const groups = groupLedger(
      [contact('a@alpha.example'), moved, freemail],
      companyMap(companies),
    );
    expect(groups).toHaveLength(1);
    expect(groups[0]?.contacts).toHaveLength(3);
    expect(groups[0]?.domains).toEqual(['alpha.example']);
  });

  it('groupIdOf は groupLedger と同じ区切りを返す', () => {
    const map = companyMap(companies);
    expect(groupIdOf(contact('a@beta.example'), map)).toBe('key:beta.example');
    expect(groupIdOf(contact('x@gmail.com'), map)).toBe(FREEMAIL_GROUP_ID);
  });
});

describe('companyChoices', () => {
  it('ドメインの会社名と、その人だけの会社名を、重複なく返す', () => {
    const choices = companyChoices(
      [contact('m@beta.example', { companyName: 'ガンマ工業' }), contact('n@beta.example')],
      [...companies, { companyKey: 'dup.example', lastAt: AT, name: 'アルファ商事株式会社' }],
    );
    expect(choices).toContain('アルファ商事株式会社');
    expect(choices).toContain('ガンマ工業');
    expect(choices.filter((c) => c === 'アルファ商事株式会社')).toHaveLength(1);
  });

  it('会社名が1つも無ければ、空の一覧を返す', () => {
    const unnamed: CompanyRecord = { companyKey: 'beta.example', lastAt: AT };
    expect(companyChoices([contact('a@beta.example')], [unnamed])).toEqual([]);
  });
});

describe('電話番号での検索', () => {
  it('ハイフン・全角・空白・括弧の違いを無視して数字だけにする', () => {
    expect(phoneDigits('03-0000-1234')).toBe('0300001234');
    expect(phoneDigits('０３（００００）１２３４')).toBe('0300001234');
    expect(phoneDigits('090 0000 5678')).toBe('09000005678');
  });

  it('+81 で始まる番号は、先頭が 0 の国内の形にそろえる', () => {
    expect(phoneDigits('+81-3-0000-1234')).toBe('0300001234');
    expect(phoneDigits('+81 (0)3 0000 1234')).toBe('0300001234');
  });

  it('数字と電話番号の記号だけで、3桁以上の検索語を電話番号とみなす', () => {
    expect(phoneQueryKey('03-0000')).toBe('030000');
    expect(phoneQueryKey('１２３４')).toBe('1234');
    expect(phoneQueryKey('12')).toBe('');
    expect(phoneQueryKey('alpha123')).toBe('');
    expect(phoneQueryKey('')).toBe('');
  });

  it('固定・携帯のどちらかが一致すれば一致とする', () => {
    expect(phoneMatches('00001234', '03-0000-1234', undefined)).toBe(true);
    expect(phoneMatches('5678', undefined, '090-0000-5678')).toBe(true);
    expect(phoneMatches('9999', '03-0000-1234', '090-0000-5678')).toBe(false);
    expect(phoneMatches('', '03-0000-1234')).toBe(false);
  });

  it('会社名検索で、ハイフンの有無が違っても電話番号で人物が見つかる', () => {
    const directory = buildDirectory(
      [
        contact('a@alpha.example', { name: '山田 太郎', phone: '03-0000-1234' }),
        contact('b@alpha.example', { name: '佐藤 花子', mobile: '090-0000-5678' }),
      ],
      companies,
      [],
    );
    const byPhone = searchDirectory(directory, '0300001234');
    expect(byPhone.flatMap((c) => c.people.map((p) => p.address))).toEqual(['a@alpha.example']);
    const byMobile = searchDirectory(directory, '０９０−００００−５６７８');
    expect(byMobile.flatMap((c) => c.people.map((p) => p.address))).toEqual(['b@alpha.example']);
  });
});
