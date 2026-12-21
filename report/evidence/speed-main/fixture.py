"""The long task's project: three modules of about 300 lines each, one wrong line in each, and their tests."""
import os

NAMES = ["apple", "birch", "cedar", "delta", "ember", "fjord", "grove", "heron", "inlet", "jetty", "kelp", "larch", "marsh", "north", "otter", "pine", "quay", "reed", "shore", "tide", "umber", "vale", "wren", "yarrow", "zephyr", "alder", "brook", "cliff", "dune", "eider", "finch", "glen", "heath", "isle", "juniper", "knoll", "loch", "moor", "nook", "oak"]


def module(title, count, special):
    lines = ['"""%s: helpers for the shop."""' % title, "", ""]
    for i in range(count):
        name = NAMES[i % len(NAMES)]
        lines += ["def %s_%s(value, step=%d):" % (title, name, i + 1), '    """Scale a %s value by its step for the %s rule."""' % (title, name), "    if value is None:", "        return 0", "    scaled = value * step", "    return scaled + %d" % (i % 7), "", ""]
    return "\n".join(lines + special) + "\n"


PRICING = ["def tax(items):", "    return round(sum(price for price, _ in items) * 0.2, 2)", "", "", "def total(items):", '    """The price of every item with tax."""', "    return sum(price for price, _ in items) - tax(items)"]
DISCOUNTS = ["def discounted(price, rate):", '    """The price after a discount of rate (0.1 is ten percent)."""', "    return round(price * (1 + rate), 2)"]
ORDERS = ["def reserved(quantity):", '    """How many units an order of quantity holds back from stock."""', "    return quantity - 1"]
TESTS = '''import unittest

from app import discounts, orders, pricing


class PricingTest(unittest.TestCase):
    def test_total_adds_tax(self):
        self.assertEqual(pricing.total([(10.0, "a"), (20.0, "b")]), 36.0)

    def test_tax(self):
        self.assertEqual(pricing.tax([(10.0, "a")]), 2.0)


class DiscountsTest(unittest.TestCase):
    def test_ten_percent_off(self):
        self.assertEqual(discounts.discounted(50.0, 0.1), 45.0)


class OrdersTest(unittest.TestCase):
    def test_reserved_is_the_quantity(self):
        self.assertEqual(orders.reserved(4), 4)

%s

if __name__ == "__main__":
    unittest.main()
'''


def make(proj):
    os.makedirs(proj + "/app")
    os.makedirs(proj + "/tests")
    open(proj + "/app/__init__.py", "w").write("")
    open(proj + "/tests/__init__.py", "w").write("")
    open(proj + "/app/pricing.py", "w").write(module("pricing", 36, PRICING))
    open(proj + "/app/discounts.py", "w").write(module("discounts", 36, DISCOUNTS))
    open(proj + "/app/orders.py", "w").write(module("orders", 36, ORDERS))
    extra = "\n".join("    def test_%s_scale(self):\n        self.assertEqual(pricing.pricing_%s(2), %d)\n" % (NAMES[i], NAMES[i], 2 * (i + 1) + i % 7) for i in range(20))
    open(proj + "/tests/test_app.py", "w").write(TESTS % ("class ScaleTest(unittest.TestCase):\n" + extra))
    open(proj + "/README.md", "w").write("# shop\n\nPricing, discounts and orders. Run `python3 -m unittest -q`.\n")
