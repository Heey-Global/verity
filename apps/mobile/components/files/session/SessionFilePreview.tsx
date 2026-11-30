import { Text, View } from 'react-native';

import type { FileMarkdownItem } from '../../../lib/fileMarkdownPreview';
import { MarkdownLine, MarkdownTable } from '../../chat/MarkdownText';
import { FileContentPreview } from '../FileContentPreview';
import { sessionFilesStyles as styles } from './sessionFilesStyles';

/** A previewed file's body in the Files sheet, the same in every tab. */
export function SessionFilePreview({ path, content }: { path: string; content: string }) {
  return (
    <FileContentPreview
      key={path}
      path={path}
      content={content}
      listStyle={styles.filesPreview}
      bodyStyle={styles.filesPreviewBody}
      textStyle={styles.filesPreviewText}
      renderMarkdown={renderMarkdown}
    />
  );
}

function renderMarkdown(item: FileMarkdownItem) {
  if (item.type === 'table') return <MarkdownTable header={item.header} rows={item.rows} />;
  if (item.type === 'code')
    return (
      <View style={styles.codeBlock}>
        {item.lang ? <Text style={styles.codeLang}>{item.lang}</Text> : null}
        <Text selectable style={styles.codeText}>
          {item.content}
        </Text>
      </View>
    );
  return (
    <MarkdownLine
      line={item.content}
      onOpenLocalFile={null}
      onOpenAppLink={null}
      sessionFileImageSource={null}
      onOpenImage={() => {}}
    />
  );
}
