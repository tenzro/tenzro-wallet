'use client';

import { useEffect, useState } from 'react';

import { type Book, loadBook } from '@/lib/identities';
import { balanceOf } from '@/lib/send';

import { useWallet } from './wallet-context';

export function useBook(): Book {
  const { wallet } = useWallet();
  const [book, setBook] = useState<Book>({ wallets: [], identities: [], held: [] });
  const account = wallet?.account;
  useEffect(() => {
    const read = () => account && setBook(loadBook(account));
    read();
    window.addEventListener('wallet-book', read);
    return () => window.removeEventListener('wallet-book', read);
  }, [account]);
  return book;
}

export function useBalances(accounts: string[]): Record<string, bigint | null> {
  const { net } = useWallet();
  const [all, setAll] = useState<Record<string, bigint | null>>({});
  const list = accounts.join(',');
  useEffect(() => {
    if (!net || !list) return;
    let live = true;
    for (const a of list.split(',')) {
      balanceOf(net.rpc, a)
        .catch(() => null)
        .then((b) => live && setAll((m) => ({ ...m, [a]: b })));
    }
    return () => {
      live = false;
    };
  }, [net, list]);
  return all;
}
