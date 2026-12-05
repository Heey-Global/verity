import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { type ScrollViewInstance, Platform, ScrollView, type ScrollViewProps } from 'react-native';

import { attachInvertedWheel } from '../lib/invertedWheel';

export const TranscriptScrollView = forwardRef<ScrollViewInstance, ScrollViewProps>(
  (props, ref) => {
    const scrollRef = useRef<ScrollViewInstance>(null);
    useImperativeHandle(ref, () => scrollRef.current!);
    useEffect(() => {
      if (Platform.OS !== 'web') return;
      const node = (
        scrollRef.current as unknown as { getScrollableNode(): HTMLElement } | null
      )?.getScrollableNode();
      if (node) return attachInvertedWheel(node);
    }, []);
    return <ScrollView {...props} ref={scrollRef} />;
  },
);
TranscriptScrollView.displayName = 'TranscriptScrollView';
