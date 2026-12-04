import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { cleanName, tidyName, isBlockedName, foldName, NAME_MAX, FALLBACK_NAME } from '../engine/names.js';
import { Room } from '../server/room.js';

describe('tidyName', () => {
  test('drops control and invisible characters, collapses space, caps length', () => {
    assert.equal(tidyName('  Nat\u0000\n  '), 'Nat');
    assert.equal(tidyName('A\u200bh\u200d Beng'), 'Ah Beng');
    assert.equal(tidyName('evil\u202egnp.exe'), 'evilgnp.exe', 'bidi override removed');
    assert.equal(tidyName('Ah    Beng'), 'Ah Beng');
    assert.equal(tidyName('x'.repeat(50)).length, NAME_MAX);
    assert.equal(tidyName('Ｎａｔ'), 'Nat', 'full-width letters folded');
  });
  test('the length cap counts characters, not UTF-16 units, and never splits an emoji', () => {
    const n = tidyName('🂡'.repeat(30));
    assert.equal([...n].length, NAME_MAX);
    assert.ok(!/[\ud800-\udbff]$/.test(n));
  });
});

describe('isBlockedName', () => {
  const blocked = ['fuck', 'FUUUCK', 'f.u.c.k', 'f u c k', 'Fück', 'sh1t', 'a$$hole', 'xXbitchXx', 'C B', 'cb', 'knn la', 'KNN', 'Chibai', 'chee bye', 'lan jiao', 'Pukimak', 'N1gger', 'Hitler99', 'ass', 'Asssss', 'rape', 'nazi', 'shit', 'bullshit', 'Shithead99', 'porn', 'wanker', 'wank', 'sohai', 'slut', 'nabei'];
  const fine = ['Nat', 'Ah Beng', 'Nazir', 'Fukuda', 'Nigam', 'Nigeria', 'Babington', 'Dickens', 'Dick Lee', 'Peacock', 'Therapist', 'Scunthorpe', 'Kshitij', 'Class act', 'Cass', 'Assam', 'as sim', 'Tit Hong', 'Sexton', 'Grape', 'Hancock', 'Mr Bean', 'Siti', 'Pedro', 'Spicy', 'Ah Lian',
    // Real names from the audience (Singapore and around) that contain a blocked word
    'Sohail', 'Yoshitaka', 'Toshiyuki', 'Hoshito', 'Mitsushita', 'Matsushita', 'Shitanshu', 'Pornchai', 'Pornpimol', 'Swankie',
    'Hitachi', 'Cockburn', 'Assunta', 'Cumberbatch', 'Slutsky', 'Nabeil', 'Fukushima', 'Penistone', 'Sexsmith', 'Dickson', 'Analise', 'Shiitake'];
  for (const n of blocked) test(`blocks ${JSON.stringify(n)}`, () => assert.equal(isBlockedName(n), true));
  for (const n of fine) test(`allows ${JSON.stringify(n)}`, () => assert.equal(isBlockedName(n), false));
  test('the source spells invisible characters as escapes, never literally', async () => {
    const { readFile } = await import('node:fs/promises');
    const src = await readFile(new URL('../engine/names.js', import.meta.url), 'utf8');
    assert.ok(!/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/.test(src));
  });
  test('fold maps look-alikes and drops accents', () => {
    assert.equal(foldName('Fück 5h1t'), 'fuck shit');
  });
});

describe('cleanName', () => {
  test('empty and blocked names become the fallback', () => {
    assert.equal(cleanName(''), FALLBACK_NAME);
    assert.equal(cleanName('\u200b'), FALLBACK_NAME);
    assert.equal(cleanName('f u c k'), FALLBACK_NAME);
    assert.equal(cleanName('Nat'), 'Nat');
  });

  test('the server applies it to hello, sit and rename', () => {
    const room = Room.create('ABCDE', 0);
    const msgs = [];
    room.connect('1', { send: (o) => msgs.push(JSON.parse(JSON.stringify(o))), bind() {} }, 0);
    const say = (o) => room.message('1', JSON.stringify(o), 0);
    const roster = () => msgs.findLast((m) => m.t === 'state').roster;
    say({ t: 'hello', name: 'sh1t' });
    say({ t: 'sit', seat: 0 });
    assert.equal(roster()[0].name, FALLBACK_NAME);
    say({ t: 'name', name: 'A\u200bna' });
    assert.equal(roster()[0].name, 'Ana');
    say({ t: 'name', name: 'cheebye' });
    assert.equal(roster()[0].name, FALLBACK_NAME);
  });
});
