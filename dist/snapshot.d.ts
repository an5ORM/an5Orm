import 'dotenv/config';
import { An5Adapter } from '@an5/adapters';
import { type DataRestoreDatabase } from './data-snapshot';
export declare function adapterToRestoreDb(adapter: Pick<An5Adapter, '$queryRawUnsafe' | '$executeRawUnsafe' | '$transaction'>): DataRestoreDatabase;
