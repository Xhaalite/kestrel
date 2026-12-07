import { type LinkMetadata } from '../types';

const URL_REGEX = /(https?:\/\/[^\s]+)/gi;

export function extractUrls(text: string): string[] {
  const urls = text.match(URL_REGEX) || [];
  return Array.from(
    new Set(
      urls
        .map((url) => {
          try {
            return new URL(url).href;
          } catch {
            return '';
          }
        })
        .filter(Boolean),
    ),
  );
}

export async function fetchLinkMetadata(url: string): Promise<LinkMetadata | null> {
  try {
    const response = await fetch('/api/link-metadata', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    });

    if (!response.ok) return null;

    const data: unknown = await response.json();
    if (
      !data ||
      typeof data !== 'object' ||
      !('url' in data) ||
      !('title' in data) ||
      !('description' in data) ||
      !('image' in data)
    )
      return null;
    const candidate = data as Record<string, unknown>;
    if (
      typeof candidate.url !== 'string' ||
      typeof candidate.title !== 'string' ||
      typeof candidate.description !== 'string' ||
      typeof candidate.image !== 'string'
    )
      return null;
    return {
      url: candidate.url,
      title: candidate.title,
      description: candidate.description,
      image: candidate.image,
    };
  } catch {
    return null;
  }
}
