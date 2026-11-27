import { describe, expect, it } from 'vitest';
import { batchLimits } from '@/background/scheduler';

const base = { baseChars: 1500, baseItems: 20 };

describe('batchLimits (배치 크기 자동 조절)', () => {
  it('지연 번역(adaptive 꺼짐)이면 설정값 그대로', () => {
    expect(batchLimits({ ...base, remainingChars: 18000, remainingItems: 120, freeSlots: 6, adaptive: false })).toEqual({ chars: 1500, items: 20 });
  });
  it('남은 글을 빈 칸 수로 고르게 나눠 한 차례에 끝나게 키운다(18,000자 ÷ 6 = 3,000)', () => {
    expect(batchLimits({ ...base, remainingChars: 18000, remainingItems: 120, freeSlots: 6, adaptive: true })).toEqual({ chars: 3000, items: 20 });
  });
  it('칸이 덜 비었으면 남은 칸 수로 나눈다(16,500자 ÷ 5 = 3,300)', () => {
    expect(batchLimits({ ...base, remainingChars: 16500, remainingItems: 110, freeSlots: 5, adaptive: true })).toEqual({ chars: 3300, items: 22 });
  });
  it('짧은 페이지는 기본 크기보다 작게 만들지 않는다', () => {
    expect(batchLimits({ ...base, remainingChars: 3000, remainingItems: 10, freeSlots: 5, adaptive: true })).toEqual({ chars: 1500, items: 20 });
  });
  it('아주 긴 페이지도 배치 하나는 4,500자·60문단을 넘기지 않는다', () => {
    expect(batchLimits({ ...base, remainingChars: 200000, remainingItems: 1500, freeSlots: 6, adaptive: true })).toEqual({ chars: 4500, items: 60 });
  });
  it('사용자가 기본 크기를 상한보다 크게 잡았으면 그 값을 존중한다', () => {
    expect(batchLimits({ baseChars: 6000, baseItems: 80, remainingChars: 200000, remainingItems: 1500, freeSlots: 6, adaptive: true })).toEqual({ chars: 6000, items: 80 });
  });
  it('빈 칸이 0 이어도 0 으로 나누지 않는다', () => {
    expect(batchLimits({ ...base, remainingChars: 4000, remainingItems: 30, freeSlots: 0, adaptive: true })).toEqual({ chars: 4000, items: 30 });
  });
});
