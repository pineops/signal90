import { ADDRESS_STATUS_LABEL, SIGN_IN_STATUS_LABEL, W9_STATUS_LABEL, type AddressStatus, type SignInStatus, type W9Status } from "@/domain/users/account-labels";
import { Chip, type ChipTone } from "@/ui/components/Chip";

/** The account health pills on Users and a person's page: words carry the meaning, the tone only flags what needs work. */

const ADDRESS_TONE: Record<AddressStatus, ChipTone> = { on_file: "success", incomplete: "warning", missing: "danger" };
const W9_TONE: Record<W9Status, ChipTone> = { current: "success", pending: "info", expiring: "warning", expired: "danger", missing: "danger" };
const SIGN_IN_TONE: Record<SignInStatus, ChipTone> = { active: "neutral", invited: "info", locked: "warning" };

export const AddressChip = ({ status }: Readonly<{ status: AddressStatus }>) => <Chip tone={ADDRESS_TONE[status]}>{ADDRESS_STATUS_LABEL[status]}</Chip>;
export const W9HealthChip = ({ status }: Readonly<{ status: W9Status }>) => <Chip tone={W9_TONE[status]}>{W9_STATUS_LABEL[status]}</Chip>;
export const SignInChip = ({ status }: Readonly<{ status: SignInStatus }>) => <Chip tone={SIGN_IN_TONE[status]}>{SIGN_IN_STATUS_LABEL[status]}</Chip>;

/** Special flags as small neutral pills; nothing when there are none. */
export function FlagChips({ flags }: Readonly<{ flags: Array<{ id: string; name: string }> }>) {
  if (!flags.length) return <span className="text-sm text-muted">None</span>;
  return (
    <span className="flex flex-wrap gap-1">
      {flags.map((f) => (
        <Chip key={f.id}>{f.name}</Chip>
      ))}
    </span>
  );
}
