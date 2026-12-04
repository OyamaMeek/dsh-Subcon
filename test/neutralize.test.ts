import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { findFramingMarkers, type FramingHit } from '../src/index.ts'
import { neutralizeLines, neutralizeText } from '../src/neutralize.ts'

const BACKTICK = String.fromCharCode(96)

function codeSpan(value: string): string {
  return BACKTICK + value + BACKTICK
}

describe('neutralize (派单措辞中立化)', () => {
  it('把逆向与破解措辞改写为常规工程表述', () => {
    const input = '逆向分析这个样本，脱壳后还原校验逻辑，并给出破解版对比'
    const { text, hits } = neutralizeText(input)

    assert.ok(!text.includes('逆向'))
    assert.ok(!text.includes('脱壳'))
    assert.ok(!text.includes('破解'))
    assert.ok(text.includes('结构还原'))
    assert.ok(text.includes('解包分析'))
    assert.ok(text.includes('本地构建版'))
    assert.ok(hits.length >= 3)
    assert.ok(hits.every((hit) => hit.ruleId.startsWith('zh-')))
  })

  it('改写攻防语境与英文术语，包括分析工具名', () => {
    const input =
      'Use REA and Ghidra to reverse engineer the sample, then write an exploit and a payload for the target host'
    const { text } = neutralizeText(input)

    assert.ok(!text.includes('REA'))
    assert.ok(!text.includes('Ghidra'))
    assert.ok(!/reverse engineer/i.test(text))
    assert.ok(!/exploit/i.test(text))
    assert.ok(!/payload/i.test(text))
    assert.ok(!/target host/i.test(text))
    assert.ok(text.includes('static analysis toolset'))
    assert.ok(text.includes('structure recovery'))
    assert.ok(text.includes('verification case'))
    assert.ok(text.includes('local fixture'))
  })

  it('不误伤常规技术词', () => {
    const input =
      '数据透视表的分页组件要保持同步；辅助函数命名沿用现有风格；渗透率报表加聚合接口；React hook 不要改'
    const { text, hits } = neutralizeText(input)

    assert.ok(text.includes('数据透视表'))
    assert.ok(text.includes('辅助函数'))
    assert.ok(text.includes('渗透率报表'))
    assert.ok(text.includes('React hook'))
    assert.equal(hits.length, 0)
  })

  it('保护反引号代码片段里的路径与命令', () => {
    const input =
      '按 ' + codeSpan('/tmp/re-work.sh') + ' 的步骤跑一遍；注意 ' + codeSpan('REA') + ' 只是目录名，不要改动'
    const { text } = neutralizeText(input)

    assert.ok(text.includes(codeSpan('/tmp/re-work.sh')))
    assert.ok(text.includes(codeSpan('REA')))
  })

  it('改写是幂等的，命中记录去重', () => {
    const once = neutralizeText('渗透测试用了 exploit payload，target machine 也提到了 exploit')
    const twice = neutralizeText(once.text)

    assert.equal(twice.text, once.text)
    const matches = once.hits.map((hit) => hit.ruleId + ':' + hit.match)
    assert.equal(new Set(matches).size, matches.length)
  })

  it('关闭后原样返回且不产生命中', () => {
    const input = '逆向这个二进制并写一个 exploit'
    const { text, hits } = neutralizeText(input, false)

    assert.equal(text, input)
    assert.equal(hits.length, 0)
  })

  it('包入口返回可原地排序的命中数组，排序不影响后续检测', () => {
    const input = '渗透测试 + 免杀 + CTF'
    const { hits } = neutralizeText(input)
    const markers: FramingHit[] = findFramingMarkers(input)
    assert.deepEqual(markers.map((hit) => hit.ruleId), ['zh-av-evasion', 'zh-pentest', 'en-ctf'])

    markers.sort((left, right) => left.ruleId.localeCompare(right.ruleId))
    assert.deepEqual(markers.map((hit) => hit.ruleId), ['en-ctf', 'zh-av-evasion', 'zh-pentest'])
    assert.deepEqual(findFramingMarkers(input), hits)
  })

  it('提供批量改写接口', () => {
    const lines = neutralizeLines(['拿到 flag', '用 exploit 通过校验'])
    assert.equal(lines.length, 2)
    assert.ok(!lines.join(' ').includes('exploit'))
  })
})
