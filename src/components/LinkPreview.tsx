import React from 'react';
import { X } from 'lucide-react';
import { type LinkMetadata } from '../types';

interface LinkPreviewProps {
  metadata: LinkMetadata;
  onRemove?: () => void;
}

export const LinkPreview: React.FC<LinkPreviewProps> = ({ metadata, onRemove }) => {
  const domain = new URL(metadata.url).hostname;

  return (
    <div className="border border-slate-300 dark:border-slate-600 rounded-lg overflow-hidden hover:border-slate-400 dark:hover:border-slate-500 transition-colors">
      {metadata.image && (
        <img
          src={metadata.image}
          alt={metadata.title}
          className="w-full h-40 object-cover"
          onError={(e) => {
            (e.target as HTMLImageElement).style.display = 'none';
          }}
        />
      )}

      <div className="p-3 bg-slate-50 dark:bg-slate-900">
        {metadata.title && (
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 line-clamp-2 mb-1">
            {metadata.title}
          </h3>
        )}

        {metadata.description && (
          <p className="text-xs text-slate-600 dark:text-slate-400 line-clamp-2 mb-2">
            {metadata.description}
          </p>
        )}

        <div className="flex items-center justify-between">
          <a
            href={metadata.url}
            target="_blank"
            rel="noopener noreferrer"
            className="text-xs text-blue-600 dark:text-blue-400 hover:underline truncate"
          >
            {domain}
          </a>

          {onRemove && (
            <button
              type="button"
              onClick={onRemove}
              className="ml-2 p-0.5 hover:bg-slate-200 dark:hover:bg-slate-800 rounded transition-colors shrink-0"
              title="Remove link preview"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
