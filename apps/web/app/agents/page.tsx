'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

/** Agents live under Identities now; old links keep working. */
export default function Agents() {
  const router = useRouter();
  useEffect(() => router.replace('/identities'), [router]);
  return <p role="status">Opening Identities…</p>;
}
