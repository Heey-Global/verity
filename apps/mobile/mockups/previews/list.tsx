import { Group, Sheet } from '../../components/ui';
import { ignore, PreviewRow, SheetContent, ShopSession } from './parts';

/** Only when this session has more than one preview; a single one opens directly. */
export default function List() {
  return (
    <>
      <ShopSession />
      <Sheet visible title="Previews" onClose={ignore}>
        <SheetContent>
          <Group>
            <PreviewRow name="Shop" detail="Website" />
            <PreviewRow name="Shop API" detail="API · Try it out" icon="code" />
          </Group>
        </SheetContent>
      </Sheet>
    </>
  );
}
