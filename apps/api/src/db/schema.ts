/**
 * Kysely가 쓰는 DB 테이블 타입. 실제 테이블은 migrations/001_init.ts가 만든다.
 * 컬럼을 바꾸면 마이그레이션과 이 파일을 같이 고친다(자동 생성이 아니다).
 *
 * 읽는 법: Generated<T> = DB가 값을 채워 주는 컬럼(insert할 때 안 넣어도 됨)
 *         ColumnType<읽을 때, insert할 때, update할 때> = 읽기·쓰기 타입이 다른 컬럼
 */
import type { ColumnType, Generated } from 'kysely';

export interface AptTradeTable {
    id: Generated<number>;
    sgg_code: string;
    sgg_name: string;
    umd_name: string;
    apt_name: string;
    // ㎡. pg는 numeric을 소수 정밀도를 지키려고 문자열("84.97")로 준다. 쓸 때는 숫자도 받는다
    exclusive_area: ColumnType<string, string | number, string | number>;
    floor: number;
    deal_amount: number;
    deal_date: ColumnType<string, string, string>; // 'YYYY-MM-DD'(database.module.ts의 date 파서)
    build_year: number | null;
}

export interface ConversationTable {
    id: Generated<string>;
    created_at: Generated<Date>;
}

export interface MessageTable {
    id: Generated<number>;
    conversation_id: string;
    role: 'user' | 'assistant';
    content: string;
    sql: string | null;
    input_tokens: number | null;
    output_tokens: number | null;
    cache_read_tokens: number | null;
    cache_creation_tokens: number | null;
    created_at: Generated<Date>;
}

export interface Database {
    apt_trade: AptTradeTable;
    conversation: ConversationTable;
    message: MessageTable;
}
