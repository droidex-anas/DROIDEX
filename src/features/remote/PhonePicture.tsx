import { ScenePhone } from '../scenes/Devices';
import { Horizon, MacBook, type LinkStage } from '../scenes/Machines';

/** This computer and a phone, which opens DROIDEX once it asks to be let in. */
export function PhonePicture({ stage, wide }: { stage: LinkStage; wide?: boolean }) {
  return (
    <Horizon stage={stage} wide={wide}>
      <MacBook shows="new" />
      <ScenePhone width={84}>
        <div className="machine-phone" />
      </ScenePhone>
    </Horizon>
  );
}
