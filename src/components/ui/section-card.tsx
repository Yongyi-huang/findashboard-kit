import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/**
 * 统一的区块卡片容器。
 *
 * 之前全站有 4 套并存的写法（glass-card 无定义 / rounded-[16px]+p-6 /
 * rounded-lg+p-5 / rounded-lg+p-4 / rounded-xl+p-5），圆角 8/12/16px、
 * 内边距 16/20/24px 各不相同，视觉上不像同一套组件。
 *
 * 现在统一为：16px 圆角 + 20px 内边距 + 1px 边框 + card 底色。
 */
interface SectionCardProps {
  children: ReactNode;
  className?: string;
}

export function SectionCard({ children, className }: SectionCardProps) {
  return (
    <div className={cn('rounded-2xl border border-border bg-card p-5', className)}>
      {children}
    </div>
  );
}

/**
 * 统一的区块标题：左侧竖条 + 15px semibold。
 *
 * 竖条此前有 7 种颜色（primary / danger / warning / red / green / blue / amber），
 * 违反 DESIGN.md「不使用多色强调」。现在统一用 primary，
 * 语义色（红涨绿跌、琥珀星级）只留给数据本身。
 */
interface SectionTitleProps {
  children: ReactNode;
  className?: string;
  /** 右侧辅助信息：数据来源、条目数等 */
  extra?: ReactNode;
}

export function SectionTitle({ children, className, extra }: SectionTitleProps) {
  return (
    <div className={cn('mb-3 flex items-center justify-between gap-2', className)}>
      <div className="flex items-center gap-1.5 text-[15px] font-semibold text-text-secondary">
        <span className="inline-block h-3.5 w-1 shrink-0 rounded-sm bg-primary" aria-hidden />
        {children}
      </div>
      {extra ? <div className="shrink-0 text-[11px] text-text-label">{extra}</div> : null}
    </div>
  );
}
