import React from 'react';
import { X } from 'lucide-react';
import EmojiPicker, { EmojiStyle, type EmojiClickData } from 'emoji-picker-react';

interface EmojiBoardProps {
  onEmojiSelect: (emoji: string) => void;
  onClose: () => void;
}

export const EmojiBoard: React.FC<EmojiBoardProps> = ({ onEmojiSelect, onClose }) => {
  const handleEmojiClick = (emojiData: EmojiClickData) => {
    onEmojiSelect(emojiData.emoji);
  };

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
      <div className="bg-white dark:bg-slate-900 rounded-xl shadow-lg max-h-[calc(100dvh-2rem)] max-w-[calc(100vw-2rem)] overflow-auto">
        <div className="flex items-center justify-between p-4 border-b border-slate-200 dark:border-slate-800">
          <h3 className="font-semibold text-slate-900 dark:text-slate-100">Pick an Emoji</h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close emoji picker"
            className="p-1 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-3">
          <EmojiPicker
            onEmojiClick={handleEmojiClick}
            emojiStyle={EmojiStyle.NATIVE}
            theme="auto"
            height={400}
            width={320}
            searchPlaceholder="Search emojis..."
          />
        </div>
      </div>
    </div>
  );
};
