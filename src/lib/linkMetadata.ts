import { type LinkMetadata } from '../types';

const URL_REGEX = /(https?:\/\/[^\s]+)/gi;

export function extractUrls(text: string): string[] {
  const urls = text.match(URL_REGEX) || [];
  return Array.from(new Set(urls.map(url => {
    try {
      return new URL(url).href;
    } catch {
      return '';
    }
  }).filter(Boolean)));
}

export async function fetchLinkMetadata(url: string): Promise<LinkMetadata | null> {
  try {
    const response = await fetch('/api/link-metadata', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    });

    if (!response.ok) return null;

    const data = await response.json() as LinkMetadata;
    return data;
  } catch {
    return null;
  }
}
