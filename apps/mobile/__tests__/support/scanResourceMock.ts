export function scanResourceMock() {
  return {
    useScanResource: (load: () => Promise<unknown>) => {
      const React = jest.requireActual<typeof import('react')>('react');
      const [data, setData] = React.useState<unknown>();
      const [error, setError] = React.useState<string>();
      const [version, setVersion] = React.useState(0);
      const reload = React.useCallback(() => setVersion((value) => value + 1), []);
      React.useEffect(() => {
        let active = true;
        void load().then(
          (result) => {
            if (!active) return;
            setData(result);
            setError(undefined);
          },
          (failure: unknown) => {
            if (active) setError(failure instanceof Error ? failure.message : String(failure));
          },
        );
        return () => {
          active = false;
        };
      }, [load, version]);
      return { data, error, setError, reload };
    },
  };
}
