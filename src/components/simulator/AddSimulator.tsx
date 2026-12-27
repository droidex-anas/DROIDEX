import { useEffect, useState } from 'react';
import type { SimulatorChoices, SimulatorDevice } from '@droidex/protocol';
import { ipcErrorMessage } from '../../lib/ipcError';
import { simulatorApi } from '../../lib/simulator';
import { Button } from '../ui/Button';
import { Dialog, DialogActions, DialogBody, DialogTitle } from '../ui/Dialog';
import { Select } from '../ui/Select';

const options = (choices: { id: string; name: string }[] = []) =>
  choices.map(({ id, name }) => ({ value: id, label: name }));

export default function AddSimulator({
  onClose,
  onAdded,
}: {
  onClose: () => void;
  onAdded: (device: SimulatorDevice) => void;
}) {
  const [choices, setChoices] = useState<SimulatorChoices | null>(null);
  const [typeId, setTypeId] = useState('');
  const [runtimeId, setRuntimeId] = useState('');
  const [adding, setAdding] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    simulatorApi()
      ?.choices()
      .then((loaded) => {
        setChoices(loaded);
        setTypeId(loaded.types.at(0)?.id ?? '');
        setRuntimeId(loaded.runtimes.at(0)?.id ?? '');
      })
      .catch((error: unknown) => {
        setProblem(ipcErrorMessage(error));
      });
  }, []);

  const add = async () => {
    setAdding(true);
    setProblem(null);
    try {
      const device = await simulatorApi()?.add({ typeId, runtimeId });
      if (device) onAdded(device);
    } catch (error) {
      setProblem(ipcErrorMessage(error));
      setAdding(false);
    }
  };

  return (
    <Dialog onClose={onClose} dismissible={!adding}>
      <DialogTitle>Add simulator</DialogTitle>
      <DialogBody>
        <div className="flex flex-col gap-4">
          <Select
            label="Device"
            className="w-full"
            value={typeId}
            options={options(choices?.types)}
            onChange={setTypeId}
            disabled={!choices || adding}
            placeholder="Loading…"
          />
          <Select
            label="iOS version"
            className="w-full"
            value={runtimeId}
            options={options(choices?.runtimes)}
            onChange={setRuntimeId}
            disabled={!choices || adding}
            placeholder="Loading…"
          />
          {problem && (
            <p role="alert" className="text-body text-danger">
              {problem}
            </p>
          )}
        </div>
      </DialogBody>
      <DialogActions>
        <Button variant="ghost" onClick={onClose} disabled={adding}>
          Cancel
        </Button>
        <Button
          variant="primary"
          loading={adding}
          busy={adding}
          disabled={!typeId || !runtimeId}
          onClick={() => {
            void add();
          }}
        >
          Add
        </Button>
      </DialogActions>
    </Dialog>
  );
}
