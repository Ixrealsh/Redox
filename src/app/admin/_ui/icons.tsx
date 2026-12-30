import type { ComponentType } from 'react';
import type { IconProps as PhosphorProps } from '@phosphor-icons/react/dist/lib/types';
import { ArrowLeft } from '@phosphor-icons/react/dist/ssr/ArrowLeft';
import { House } from '@phosphor-icons/react/dist/ssr/House';
import { UsersThree } from '@phosphor-icons/react/dist/ssr/UsersThree';
import { GearSix } from '@phosphor-icons/react/dist/ssr/GearSix';
import { ClockCounterClockwise } from '@phosphor-icons/react/dist/ssr/ClockCounterClockwise';
import { ChartBar } from '@phosphor-icons/react/dist/ssr/ChartBar';
import { ChatText } from '@phosphor-icons/react/dist/ssr/ChatText';
import { ImageSquare } from '@phosphor-icons/react/dist/ssr/ImageSquare';
import { DotsThree } from '@phosphor-icons/react/dist/ssr/DotsThree';
import { Printer } from '@phosphor-icons/react/dist/ssr/Printer';
import { Eye } from '@phosphor-icons/react/dist/ssr/Eye';
import { EyeSlash } from '@phosphor-icons/react/dist/ssr/EyeSlash';
import { Key } from '@phosphor-icons/react/dist/ssr/Key';
import { Bell } from '@phosphor-icons/react/dist/ssr/Bell';
import { WarningCircle } from '@phosphor-icons/react/dist/ssr/WarningCircle';
import { NotePencil } from '@phosphor-icons/react/dist/ssr/NotePencil';
import { LinkSimple } from '@phosphor-icons/react/dist/ssr/LinkSimple';
import { ArrowUUpLeft } from '@phosphor-icons/react/dist/ssr/ArrowUUpLeft';
import { Camera } from '@phosphor-icons/react/dist/ssr/Camera';
import { ArrowsDownUp } from '@phosphor-icons/react/dist/ssr/ArrowsDownUp';
import { Broom } from '@phosphor-icons/react/dist/ssr/Broom';
import { SignOut } from '@phosphor-icons/react/dist/ssr/SignOut';
import { Moon } from '@phosphor-icons/react/dist/ssr/Moon';
import { Sun } from '@phosphor-icons/react/dist/ssr/Sun';
import { Question } from '@phosphor-icons/react/dist/ssr/Question';
import { Package } from '@phosphor-icons/react/dist/ssr/Package';
import { ArrowSquareOut } from '@phosphor-icons/react/dist/ssr/ArrowSquareOut';

/** Icons only the admin uses, kept out of the shop's own set so customers never download them. */
function phosphor(Glyph: ComponentType<PhosphorProps>, name: string, defaults: Partial<PhosphorProps> = {}) {
  const Icon = (props: PhosphorProps) => <Glyph aria-hidden="true" focusable="false" size={20} weight="regular" {...defaults} {...props} />;
  Icon.displayName = name;
  return Icon;
}

export type AdminIcon = ReturnType<typeof phosphor>;

export const BackIcon = phosphor(ArrowLeft, 'BackIcon');
export const HomeIcon = phosphor(House, 'HomeIcon');
export const TeamIcon = phosphor(UsersThree, 'TeamIcon');
export const GearIcon = phosphor(GearSix, 'GearIcon');
export const HistoryIcon = phosphor(ClockCounterClockwise, 'HistoryIcon');
export const ReportIcon = phosphor(ChartBar, 'ReportIcon');
export const TextIcon = phosphor(ChatText, 'TextIcon');
export const PictureIcon = phosphor(ImageSquare, 'PictureIcon');
export const MoreIcon = phosphor(DotsThree, 'MoreIcon', { weight: 'bold' });
export const PrintIcon = phosphor(Printer, 'PrintIcon');
export const EyeIcon = phosphor(Eye, 'EyeIcon');
export const EyeOffIcon = phosphor(EyeSlash, 'EyeOffIcon');
export const KeyIcon = phosphor(Key, 'KeyIcon');
export const BellIcon = phosphor(Bell, 'BellIcon');
export const WarnIcon = phosphor(WarningCircle, 'WarnIcon');
export const NoteIcon = phosphor(NotePencil, 'NoteIcon');
export const LinkIcon = phosphor(LinkSimple, 'LinkIcon');
export const UndoIcon = phosphor(ArrowUUpLeft, 'UndoIcon');
export const CameraIcon = phosphor(Camera, 'CameraIcon');
export const SortIcon = phosphor(ArrowsDownUp, 'SortIcon');
export const BroomIcon = phosphor(Broom, 'BroomIcon');
export const SignOutIcon = phosphor(SignOut, 'SignOutIcon');
export const MoonIcon = phosphor(Moon, 'MoonIcon');
export const SunIcon = phosphor(Sun, 'SunIcon');
export const HelpIcon = phosphor(Question, 'HelpIcon');
export const StockIcon = phosphor(Package, 'StockIcon');
export const OpenIcon = phosphor(ArrowSquareOut, 'OpenIcon');
