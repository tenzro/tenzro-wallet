/**
 * Plain words about fees, spam and sponsors. English, and Finnish when the
 * browser asks for it. One place, so the account page, the change panel and
 * the sponsor errors say the same thing.
 */

import { useEffect, useState } from 'react';

export type Lang = 'en' | 'fi';

export const langOf = (tag: string | undefined): Lang => (tag?.toLowerCase().startsWith('fi') ? 'fi' : 'en');

export function useLang(): Lang {
  const [lang, setLang] = useState<Lang>('en');
  useEffect(() => setLang(langOf(navigator.language)), []);
  return lang;
}

type Words = {
  title: string;
  registered: string;
  notRegistered: string;
  notFounder: string;
  why: string;
  testnet: string;
  stepsTitle: string;
  step1: string;
  step2: (amount: string) => string;
  step3: string;
  step4: string;
  addressLabel: string;
  amountLabel: string;
  copyAmount: string;
  copiedAmount: string;
  waiting: string;
  sponsored: string;
  limitReached: string;
  sponsorEmpty: string;
  sponsorOff: string;
  sponsorFailed: (status: number) => string;
  register: string;
  checkAgain: string;
  nameLabel: string;
  holds: (v: string) => string;
  sendMore: (v: string) => string;
  enough: string;
  rowRegister: string;
  rowDevice: string;
  rowRecovery: string;
  rowAll: string;
  gasNote: string;
  after: (change: string) => string;
  recoveryKeep: (keep: string, has: string) => string;
  feeHolds: (v: string) => string;
  moveBack: string;
};

const en: Words = {
  title: 'Your identity on the network',
  registered: 'Registered.',
  notRegistered: 'Not registered yet. Until it is, devices and recovery you approve are kept here but do not count.',
  notFounder: 'Not registered yet. Open this wallet on the device that created it to register it.',
  why: 'Every change on the network carries a small fee. The fee keeps the network free of spam: nobody can flood it with free requests.',
  testnet: 'This is a test network. Test TNZO has no money value.',
  stepsTitle: 'How to register',
  step1: 'Copy the fee address below. It is this passkey’s own address, not your wallet address.',
  step2: (a) => `Send ${a} or a little more to it from any wallet that holds test TNZO.`,
  step3: 'Come back here and press Check again. The balance updates by itself when you return to this page.',
  step4: 'Press Register identity.',
  addressLabel: 'Fee address',
  amountLabel: 'Amount to send',
  copyAmount: 'Copy amount',
  copiedAmount: 'Copied',
  waiting: 'Registering takes about three minutes because the second signature is slow on purpose. Keep this page open. If you close it, nothing is lost: open it again and press Register identity.',
  sponsored:
    'Sponsored means a business pays the fee for you. Its relay pays only for changes you approved, only for a limited number per address and per hour, and it cannot change anything you did not approve.',
  limitReached:
    'The sponsor has paid the most it allows for this address or this hour. Your approval is kept. Try again in an hour, or send the fee yourself.',
  sponsorEmpty: 'The sponsor has no funds left to pay fees right now. Your approval is kept. Send the fee yourself, or try again later.',
  sponsorOff: 'This wallet has no sponsor. Send the fee yourself or share the request code with someone who will.',
  sponsorFailed: (s) => `The sponsor could not pay this change (code ${s}). Your approval is kept. Try again later or send the fee yourself.`,
  register: 'Register identity',
  checkAgain: 'Check again',
  nameLabel: 'Public name (anyone can read it on the network)',
  holds: (v) => `It holds ${v}.`,
  sendMore: (v) => ` Send ${v} more to cover all three.`,
  enough: ' Enough for all three.',
  rowRegister: 'Register your identity (once)',
  rowDevice: 'Add a device (each)',
  rowRecovery: 'Register recovery',
  rowAll: 'All three',
  gasNote:
    'Registering is two entries on the network at a fixed fee each, plus a network fee. The network fee moves a little: sending slightly more is safe.',
  after: (c) => `Adding or removing a device, or changing recovery: ${c} each. Paid from the fee address if it holds that much, otherwise from your wallet.`,
  recoveryKeep: (k, h) => `Recovering with a lost device is paid by your wallet address: keep at least ${k} there. It holds ${h}.`,
  feeHolds: (v) => `Fee address, holding ${v}. Only this device’s passkey controls it: send what fees need, not savings.`,
  moveBack: 'Move what is left to my wallet',
};

const fi: Words = {
  title: 'Identiteettisi verkossa',
  registered: 'Rekisteröity.',
  notRegistered: 'Ei vielä rekisteröity. Siihen asti hyväksymäsi laitteet ja palautus säilyvät täällä, mutta eivät ole voimassa.',
  notFounder: 'Ei vielä rekisteröity. Avaa lompakko laitteella, jolla se luotiin, ja rekisteröi se siellä.',
  why: 'Jokaisesta muutoksesta verkossa peritään pieni maksu. Maksu pitää verkon vapaana roskapostista: kukaan ei voi tulvia sitä ilmaisilla pyynnöillä.',
  testnet: 'Tämä on testiverkko. Testi-TNZO:lla ei ole rahallista arvoa.',
  stepsTitle: 'Näin rekisteröit',
  step1: 'Kopioi alla oleva maksuosoite. Se on tämän pääsyavaimen oma osoite, ei lompakkosi osoite.',
  step2: (a) => `Lähetä sinne ${a} tai hieman enemmän mistä tahansa lompakosta, jossa on testi-TNZO:ta.`,
  step3: 'Palaa tänne ja paina Tarkista uudelleen. Saldo päivittyy myös itsestään, kun palaat sivulle.',
  step4: 'Paina Rekisteröi identiteetti.',
  addressLabel: 'Maksuosoite',
  amountLabel: 'Lähetettävä summa',
  copyAmount: 'Kopioi summa',
  copiedAmount: 'Kopioitu',
  waiting:
    'Rekisteröinti kestää noin kolme minuuttia, koska toinen allekirjoitus on tarkoituksella hidas. Pidä sivu auki. Jos suljet sen, mitään ei katoa: avaa se uudelleen ja paina Rekisteröi identiteetti.',
  sponsored:
    'Sponsoroitu tarkoittaa, että yritys maksaa maksun puolestasi. Sen välittäjä maksaa vain hyväksymiesi muutosten maksuja, vain rajatun määrän osoitetta ja tuntia kohden, eikä se voi muuttaa mitään, mitä et ole hyväksynyt.',
  limitReached:
    'Sponsori on maksanut enimmäismäärän, jonka se sallii tälle osoitteelle tai tälle tunnille. Hyväksyntäsi säilyy. Yritä tunnin kuluttua uudelleen tai lähetä maksu itse.',
  sponsorEmpty: 'Sponsorilla ei ole juuri nyt varoja maksujen maksamiseen. Hyväksyntäsi säilyy. Lähetä maksu itse tai yritä myöhemmin uudelleen.',
  sponsorOff: 'Tällä lompakolla ei ole sponsoria. Lähetä maksu itse tai jaa pyyntökoodi jollekulle, joka lähettää sen.',
  sponsorFailed: (s) => `Sponsori ei voinut maksaa tätä muutosta (koodi ${s}). Hyväksyntäsi säilyy. Yritä myöhemmin uudelleen tai lähetä maksu itse.`,
  register: 'Rekisteröi identiteetti',
  checkAgain: 'Tarkista uudelleen',
  nameLabel: 'Julkinen nimi (kuka tahansa voi lukea sen verkossa)',
  holds: (v) => `Saldo on ${v}.`,
  sendMore: (v) => ` Lähetä vielä ${v}, niin kaikki kolme vaihetta on katettu.`,
  enough: ' Riittää kaikkiin kolmeen.',
  rowRegister: 'Rekisteröi identiteettisi (kerran)',
  rowDevice: 'Lisää laite (kukin)',
  rowRecovery: 'Rekisteröi palautus',
  rowAll: 'Kaikki kolme',
  gasNote:
    'Rekisteröinti on kaksi merkintää verkossa, kummallekin kiinteä maksu, sekä verkkomaksu. Verkkomaksu elää hieman: hieman suuremman summan lähettäminen on turvallista.',
  after: (c) => `Laitteen lisääminen tai poisto tai palautuksen muuttaminen: ${c} kerta. Maksetaan maksuosoitteesta, jos siinä on tarpeeksi, muuten lompakostasi.`,
  recoveryKeep: (k, h) => `Palautuksen hävinneellä laitteella maksaa lompakkosi osoite: pidä siinä vähintään ${k}. Siinä on ${h}.`,
  feeHolds: (v) => `Maksuosoite, saldo ${v}. Vain tämän laitteen pääsyavain hallitsee sitä: lähetä sinne maksuihin tarvittava, ei säästöjä.`,
  moveBack: 'Siirrä jäännös lompakkooni',
};

export const WORDS: Record<Lang, Words> = { en, fi };

/** What to tell a person when the sponsor refuses (status from the sponsor). */
export function sponsorMessage(status: number, lang: Lang = 'en'): string {
  const w = WORDS[lang];
  if (status === 429) return w.limitReached;
  if (status === 402 || status === 503) return w.sponsorEmpty;
  return w.sponsorFailed(status);
}

export const sponsorOff = (lang: Lang = 'en') => WORDS[lang].sponsorOff;
