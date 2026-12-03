"""
숫자를 한국어 읽기로 바꾼다 (XTTS는 "8:10", "937번"을 제대로 못 읽어서).

  8:10 출발        → 여덟 시 십 분 출발
  937번 버스 3분 후 → 구백삼십칠 번 버스 삼 분 후
  2정거장 전       → 두 정거장 전
  1호선 15%        → 일 호선 십오 퍼센트
"""
from __future__ import annotations

import re

_DIG = "영일이삼사오육칠팔구"
_SMALL = ["", "십", "백", "천"]
_BIG = ["", "만", "억", "조"]

_NATIVE_ONES = ["", "한", "두", "세", "네", "다섯", "여섯", "일곱", "여덟", "아홉"]
_NATIVE_TENS = ["", "열", "스물", "서른", "마흔", "쉰", "예순", "일흔", "여든", "아흔"]

# 고유어 수사를 쓰는 단위 (99 이하만)
_NATIVE_UNITS = "시|시간|개|명|살|정거장|정류장|번째|잔|대|마리|권|군데|가지|곳|장|벌|켤레"


def sino(n: int) -> str:
    """한자어 수: 937 → 구백삼십칠, 10000 → 만"""
    if n == 0:
        return "영"
    out = []
    group = 0
    while n > 0:
        part = n % 10000
        if part:
            s = ""
            for i in range(3, -1, -1):
                d = part // (10 ** i) % 10
                if d:
                    s += ("" if d == 1 and i > 0 else _DIG[d]) + _SMALL[i]
            if group == 1 and part == 1:
                s = ""  # "일만" 대신 "만"
            out.append(s + _BIG[group])
        n //= 10000
        group += 1
    return "".join(reversed(out))


def native(n: int) -> str:
    """고유어 수 (1~99): 2 → 두, 20 → 스무, 21 → 스물한"""
    if not 0 < n < 100:
        return sino(n)
    t, o = divmod(n, 10)
    if t == 2 and o == 0:
        return "스무"
    return _NATIVE_TENS[t] + _NATIVE_ONES[o]


def _time(m: re.Match) -> str:
    h, mi = int(m.group(1)), int(m.group(2))
    pre = ""
    if 13 <= h <= 23:
        pre, h = "오후 ", h - 12
    hour = pre + (native(h) if 1 <= h <= 12 else sino(h))
    if mi == 0:
        return f"{hour} 시"
    if mi == 30 and m.group(3) is None:
        return f"{hour} 시 삼십 분"
    return f"{hour} 시 {sino(mi)} 분"


def read_numbers(text: str) -> str:
    # 쉼표 있는 큰 수 1,200 → 1200
    text = re.sub(r"(?<=\d),(?=\d{3}(?!\d))", "", text)
    # 시각 8:10, 08:10 (초는 버림)
    text = re.sub(r"(?<!\d)(\d{1,2}):(\d{2})(:\d{2})?(?!\d)", _time, text)
    # 퍼센트
    text = re.sub(r"(\d+(?:\.\d+)?)\s*%", lambda m: f"{m.group(1)} 퍼센트", text)
    # 고유어 단위: 2정거장, 3개, 1시간 (시는 위에서 처리하지 못한 "8시" 형태)
    text = re.sub(
        rf"(?<![\d.])(\d{{1,2}})\s*({_NATIVE_UNITS})(?![가-힣]*호선)",
        lambda m: f"{native(int(m.group(1)))} {m.group(2)}",
        text,
    )
    # 소수 1.5 → 일 점 오
    text = re.sub(
        r"(?<![\d.])(\d+)\.(\d+)(?![\d.])",
        lambda m: f"{sino(int(m.group(1)))} 점 {''.join(_DIG[int(c)] for c in m.group(2))}",
        text,
    )
    # 나머지 정수는 한자어로. 단위가 바로 붙으면 띄어서 읽기
    def _rest(m: re.Match) -> str:
        s = m.group(0)
        if len(s) > 12:  # 전화번호처럼 긴 건 한 자리씩
            return " ".join(_DIG[int(c)] for c in s)
        if len(s) > 1 and s.startswith("0"):  # 010, 07 같은 건 한 자리씩
            return " ".join("공" if c == "0" else _DIG[int(c)] for c in s)
        return sino(int(s)) + " "
    text = re.sub(r"\d+", _rest, text)
    return re.sub(r"\s+", " ", text).replace(" .", ".").replace(" ,", ",").strip()


if __name__ == "__main__":
    for t in [
        "8:10에 출발하세요.", "937번 버스 3분 후, 2정거장 전이에요.", "07:30 기상",
        "1호선 반월당역 15:05 열차", "준비 시간은 60분, 1시간이에요.", "기온 12.5도, 습도 45%",
        "요금 1,500원", "오늘 일정 3개", "20살", "9시까지 회사",
    ]:
        print(f"{t}  →  {read_numbers(t)}")
