"""Age arithmetic used by distribution rules.

- A fractional age such as 59½ is reached on the date that many years and months after birth
  (Pub. 590-B: "the date that is 6 calendar months after the 59th birthday"); a birthday on the
  31st reached in a 30-day month falls on that month's last day.
- RMD and life-expectancy tables use the age on the birthday in the year (Pub. 590-B ch. 1).
- Year-based rules (rule of 55, the year an RMD age is reached) use the calendar year.
"""

from __future__ import annotations

import calendar
from datetime import date
from decimal import Decimal


def add_years_months(start: date, years: int, months: int = 0) -> date:
    total = start.month - 1 + months
    year = start.year + years + total // 12
    month = total % 12 + 1
    day = min(start.day, calendar.monthrange(year, month)[1])
    return date(year, month, day)


def date_reaching(birth_date: date, age: Decimal) -> date:
    """The date a person born on `birth_date` reaches `age` (whole months only, e.g. 59.5)."""
    whole = int(age)
    months = (age - whole) * 12
    if months != int(months):
        raise ValueError(f"age {age} is not a whole number of months")
    return add_years_months(birth_date, whole, int(months))


def has_reached(birth_date: date, age: Decimal, on: date) -> bool:
    return on >= date_reaching(birth_date, age)


def age_on_birthday_in(birth_date: date, year: int) -> int:
    """Age attained on the birthday in `year` (the life-expectancy table row)."""
    return year - birth_date.year


def year_reaching(birth_date: date, age: Decimal) -> int:
    return date_reaching(birth_date, age).year


def tax_age_end_of_year(birth_date: date, year: int) -> int:
    """Age at the end of the tax year for Form 1040: a person is treated as reaching an age the day
    before the birthday, so a January 1 birthday counts for the year before."""
    age = year - birth_date.year
    if (birth_date.month, birth_date.day) == (1, 1):
        age += 1
    return age
