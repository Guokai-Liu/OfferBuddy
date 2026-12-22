# 🎁 OfferBuddy · Stage 07：算法手撕模板 & 边界自测清单

> 达成 **300 Stars** 社区里程碑自动解锁！内含 OfferBuddy 内置判题库 **6 道高频手撕题** 的题面、示例、Python 参考解、随机对拍维度与通用 ACM 手撕 I/O 速查模板。

## 一、四语言手撕提交前 6 项自测清单
1. **空输入与最小规模**：空数组、空串、长度为 1、全部相同元素。
2. **负数与极值**：全负数（如最大子数组和）、整数溢出（Java/C++ 注意 `long` / `long long`）。
3. **顺序与重叠边界**：区间相切 `[1,2]` 与 `[2,3]` 是否合并；排序稳定性。
4. **重复元素与哈希键**：`two-sum` 不能重复使用同一元素下标。
5. **栈/窗口状态清理**：遍历结束栈是否为空；左指针只右移不回退。
6. **复杂度口述**：主动先报时间/空间复杂度，再问是否需要原地优化。

## 二、ACM 手撕 I/O 速查模板

```python
# Python：快读模板
import sys
data = sys.stdin.read().split()
it = iter(data)
n = int(next(it))
nums = [int(next(it)) for _ in range(n)]
```

```java
// Java：BufferedReader 快读
BufferedReader br = new BufferedReader(new InputStreamReader(System.in));
StringTokenizer st = new StringTokenizer(br.readLine());
int n = Integer.parseInt(st.nextToken());
```

```cpp
// C++：解绑同步
ios::sync_with_stdio(false);
cin.tie(nullptr);
```

```go
// Go：bufio 快读
in := bufio.NewReader(os.Stdin)
var n int
fmt.Fscan(in, &n)
```

---

## 三、OfferBuddy 内置 6 道判题题目与参考解

### 1. 两数之和（`two-sum` · Easy）

**标签：** 数组 / 哈希表

给定整数数组 nums 和目标值 target，返回两个不同元素的下标，使它们的和等于 target。保证恰好有一组解，下标顺序不限，同一元素不能重复使用。

示例：nums = [4, 8, 1, 6]，target = 10，返回 [0, 3]。数组长度为 2 到 10000。

**示例用例：**
- 输入：`[[4, 8, 1, 6], 10]` → 输出：`[0, 3]`
- 输入：`[[-3, 4, 2], -1]` → 输出：`[0, 2]`
- 输入：`[[5, 5], 10]` → 输出：`[0, 1]`

**Python 参考实现：**
```python
class Solution:
    def twoSum(self, nums, target):
        seen = {}
        for i, value in enumerate(nums):
            if target - value in seen:
                return [seen[target - value], i]
            seen[value] = i
```

---

### 2. 最大连续子数组和（`maximum-subarray` · Medium）

**标签：** 数组 / 动态规划

给定非空整数数组 nums，求一个非空连续子数组的最大元素和，并返回这个和。

示例：nums = [3, -4, 5, 2, -1]，返回 7，对应连续子数组 [5, 2]。数组长度不超过 10000。

**示例用例：**
- 输入：`[[3, -4, 5, 2, -1]]` → 输出：`7`
- 输入：`[[-5, -2, -9]]` → 输出：`-2`
- 输入：`[[6]]` → 输出：`6`

**Python 参考实现：**
```python
class Solution:
    def maxSubArray(self, nums):
        current = best = nums[0]
        for value in nums[1:]:
            current = max(value, current + value)
            best = max(best, current)
        return best
```

---

### 3. 括号序列校验（`valid-parentheses` · Easy）

**标签：** 栈 / 字符串

输入只包含 ()、[]、{} 的字符串 s。每一个右括号必须与最近尚未匹配的同类型左括号对应，判断整个字符串是否匹配成功。空字符串也算有效。

示例：s = "([]{})"，返回 true；s = "([)]"，返回 false。字符串长度不超过 10000。

**示例用例：**
- 输入：`["([]{})"]` → 输出：`true`
- 输入：`["([)]"]` → 输出：`false`
- 输入：`[""]` → 输出：`true`

**Python 参考实现：**
```python
class Solution:
    def isValid(self, s):
        stack = []
        pairs = {')': '(', ']': '[', '}': '{'}
        for ch in s:
            if ch in '([{':
                stack.append(ch)
            elif not stack or stack.pop() != pairs[ch]:
                return False
        return not stack
```

---

### 4. 最长无重复字符子串（`longest-substring-without-repeating-characters` · Medium）

**标签：** 字符串 / 滑动窗口

给定字符串 s，返回其中不含重复字符的最长连续子串的长度。子串必须连续，空字符串返回 0。

示例：s = "abcaef"，返回 5，对应 "bcaef"。输入由 ASCII 字符组成，长度不超过 10000。

**示例用例：**
- 输入：`["abcaef"]` → 输出：`5`
- 输入：`["aaaa"]` → 输出：`1`
- 输入：`[""]` → 输出：`0`

**Python 参考实现：**
```python
class Solution:
    def lengthOfLongestSubstring(self, s):
        last = {}
        left = best = 0
        for right, ch in enumerate(s):
            left = max(left, last.get(ch, -1) + 1)
            best = max(best, right - left + 1)
            last[ch] = right
        return best
```

---

### 5. 合并重叠区间（`merge-intervals` · Medium）

**标签：** 数组 / 排序

给定若干闭区间 intervals，每项为 [start, end] 且 start 不大于 end。合并所有相互重叠的区间，并按起点升序返回不重叠的结果。端点相接的闭区间也应合并。

示例：[[6, 8], [1, 4], [4, 7]] 返回 [[1, 8]]。至少有一个区间，区间数不超过 10000。

**示例用例：**
- 输入：`[[[6, 8], [1, 4], [4, 7]]]` → 输出：`[[1, 8]]`
- 输入：`[[[2, 3], [7, 9]]]` → 输出：`[[2, 3], [7, 9]]`
- 输入：`[[[0, 0]]]` → 输出：`[[0, 0]]`

**Python 参考实现：**
```python
class Solution:
    def merge(self, intervals):
        result = []
        for start, end in sorted(intervals):
            if result and start <= result[-1][1]:
                result[-1][1] = max(result[-1][1], end)
            else:
                result.append([start, end])
        return result
```

---

### 6. 除自身以外的数组乘积（`product-of-array-except-self` · Medium）

**标签：** 数组 / 前缀和

给定长度至少为 2 的整数数组 nums，返回数组 result，其中 result[i] 等于 nums 中除 nums[i] 外所有元素的乘积。要求 O(n) 时间，不能使用除法。输入与中间结果均在 32 位有符号整数范围内。

示例：nums = [2, 3, 4]，返回 [12, 8, 6]。注意数组可能包含零。

**示例用例：**
- 输入：`[[2, 3, 4]]` → 输出：`[12, 8, 6]`
- 输入：`[[-1, 1, 0, -3, 3]]` → 输出：`[0, 0, 9, 0, 0]`
- 输入：`[[0, 0]]` → 输出：`[0, 0]`

**Python 参考实现：**
```python
class Solution:
    def productExceptSelf(self, nums):
        result = [1] * len(nums)
        prefix = 1
        for i, value in enumerate(nums):
            result[i] = prefix
            prefix *= value
        suffix = 1
        for i in range(len(nums) - 1, -1, -1):
            result[i] *= suffix
            suffix *= nums[i]
        return result
```

---
