import { createUseTranslation } from '../i18n';
import en from './en/permissions.json';
import zhCN from './zh-CN/permissions.json?url&no-inline';

export const usePermissionTranslation = createUseTranslation(en, zhCN);
export type Translate = ReturnType<typeof usePermissionTranslation>;
