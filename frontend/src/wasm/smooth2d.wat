;; Float16 binomial smoothing. All grid loads/stores are 16-bit; arithmetic
;; uses registers only. Missing centers and the outer boundary stay missing/
;; unchanged; valid neighbors renormalize the 1-2-1 / 2-4-2 / 1-2-1 kernel.
(module
  (memory (export "memory") 9 4096)
  ;; Fixed half-value lookup, shared by all calls; never a full-grid float buffer.
  (global $lookup_ready (mut i32) (i32.const 0))

  (func $half_value (param $bits i32) (result f64)
    (local $exponent i32) (local $fraction i32) (local $sign i64)
    (local.set $exponent (i32.and (i32.shr_u (local.get $bits) (i32.const 10)) (i32.const 31)))
    (local.set $fraction (i32.and (local.get $bits) (i32.const 1023)))
    (local.set $sign (i64.shl (i64.extend_i32_u (i32.and (local.get $bits) (i32.const 32768))) (i64.const 48)))
    (if (i32.eqz (local.get $exponent))
      (then
        (return (f64.mul
          (if (result f64) (i64.eqz (local.get $sign)) (then (f64.const 1)) (else (f64.const -1)))
          (f64.mul (f64.convert_i32_u (local.get $fraction)) (f64.const 0x1p-24))))))
    (if (i32.eq (local.get $exponent) (i32.const 31))
      (then (return (f64.reinterpret_i64 (i64.or (local.get $sign)
        (i64.or (i64.const 0x7ff0000000000000) (i64.shl (i64.extend_i32_u (local.get $fraction)) (i64.const 42))))))))
    (f64.reinterpret_i64 (i64.or (local.get $sign) (i64.or
      (i64.shl (i64.extend_i32_u (i32.add (local.get $exponent) (i32.const 1008))) (i64.const 52))
      (i64.shl (i64.extend_i32_u (local.get $fraction)) (i64.const 42)))))
  )

  ;; Unsigned right shift with IEEE ties-to-even rounding.
  (func $round_shift (param $value i64) (param $shift i64) (result i32)
    (local $base i64) (local $remainder i64) (local $half i64)
    (local.set $base (i64.shr_u (local.get $value) (local.get $shift)))
    (local.set $remainder (i64.and (local.get $value)
      (i64.sub (i64.shl (i64.const 1) (local.get $shift)) (i64.const 1))))
    (local.set $half (i64.shl (i64.const 1) (i64.sub (local.get $shift) (i64.const 1))))
    (if (i32.or (i64.gt_u (local.get $remainder) (local.get $half))
      (i32.and (i64.eq (local.get $remainder) (local.get $half))
        (i64.ne (i64.and (local.get $base) (i64.const 1)) (i64.const 0))))
      (then (local.set $base (i64.add (local.get $base) (i64.const 1)))))
    (i32.wrap_i64 (local.get $base))
  )

  (func $half_bits (export "half_bits") (param $value f64) (result i32)
    (local $word i64) (local $exponent i32) (local $fraction i64) (local $sign i32)
    (local.set $word (i64.reinterpret_f64 (local.get $value)))
    (local.set $sign (i32.and (i32.wrap_i64 (i64.shr_u (local.get $word) (i64.const 48))) (i32.const 32768)))
    (local.set $exponent (i32.and (i32.wrap_i64 (i64.shr_u (local.get $word) (i64.const 52))) (i32.const 2047)))
    (local.set $fraction (i64.and (local.get $word) (i64.const 0xfffffffffffff)))
    (if (i32.eq (local.get $exponent) (i32.const 2047))
      (then (return (i32.or (local.get $sign)
        (if (result i32) (i64.eqz (local.get $fraction)) (then (i32.const 0x7c00)) (else (i32.const 0x7e00)))))))
    (if (i32.lt_u (local.get $exponent) (i32.const 998)) (then (return (local.get $sign))))
    (if (i32.ge_u (local.get $exponent) (i32.const 1039)) (then (return (i32.or (local.get $sign) (i32.const 0x7c00)))))
    (local.set $fraction (i64.or (local.get $fraction) (i64.const 0x10000000000000)))
    (if (i32.lt_u (local.get $exponent) (i32.const 1009))
      (then (return (i32.or (local.get $sign) (call $round_shift (local.get $fraction)
        (i64.extend_i32_u (i32.sub (i32.const 1051) (local.get $exponent))))))))
    (i32.or (local.get $sign) (i32.add
      (i32.shl (i32.sub (local.get $exponent) (i32.const 1009)) (i32.const 10))
      (call $round_shift (local.get $fraction) (i64.const 42))))
  )

  (func $ensure_lookup (local $index i32)
    (if (i32.eqz (global.get $lookup_ready)) (then
      (loop $init_lookup
        (f64.store (i32.shl (local.get $index) (i32.const 3)) (call $half_value (local.get $index)))
        (local.set $index (i32.add (local.get $index) (i32.const 1)))
        (br_if $init_lookup (i32.lt_u (local.get $index) (i32.const 65536))))
      (global.set $lookup_ready (i32.const 1))
      (local.set $index (i32.const 0))))
  )

  (func (export "smooth") (param $src i32) (param $tmp i32)
    (param $nx i32) (param $ny i32) (param $passes i32) (param $passes_y i32) (param $missing i32) (result i32)
    (local $size i32) (local $index i32) (local $pass i32) (local $x i32) (local $y i32)
    (local $bits i32) (local $weights i32) (local $active_x i32) (local $active_y i32)
    (local $swap i32) (local $address i32) (local $center i32) (local $sum f64)
    (call $ensure_lookup)
    (local.set $size (i32.mul (local.get $nx) (local.get $ny)))
    (block $clean_done (loop $clean
      (br_if $clean_done (i32.ge_u (local.get $index) (local.get $size)))
      (local.set $address (i32.add (local.get $src) (i32.mul (local.get $index) (i32.const 2))))
      (if (i32.eq (i32.load16_u (local.get $address)) (local.get $missing))
        (then (i32.store16 (local.get $address) (i32.const 0x7e00))))
      (local.set $index (i32.add (local.get $index) (i32.const 1)))
      (br $clean)))
    (block $done (loop $pass_loop
      (br_if $done (i32.and (i32.ge_u (local.get $pass) (local.get $passes))
        (i32.ge_u (local.get $pass) (local.get $passes_y))))
      (local.set $active_x (i32.lt_u (local.get $pass) (local.get $passes)))
      (local.set $active_y (i32.lt_u (local.get $pass) (local.get $passes_y)))
      (memory.copy (local.get $tmp) (local.get $src) (i32.mul (local.get $size) (i32.const 2)))
      (local.set $y (i32.const 1))
      (block $rows_done (loop $rows
        (br_if $rows_done (i32.ge_s (local.get $y) (i32.sub (local.get $ny) (i32.const 1))))
        (local.set $x (i32.const 1))
        (block $cols_done (loop $cols
          (br_if $cols_done (i32.ge_s (local.get $x) (i32.sub (local.get $nx) (i32.const 1))))
          (local.set $index (i32.add (i32.mul (local.get $y) (local.get $nx)) (local.get $x)))
          (local.set $center (i32.add (local.get $src) (i32.mul (local.get $index) (i32.const 2))))
          (local.set $bits (i32.load16_u (local.get $center)))
          (if (i32.le_u (i32.and (local.get $bits) (i32.const 0x7fff)) (i32.const 0x7c00))
            (then
              (local.set $sum (f64.mul (f64.load (i32.shl (local.get $bits) (i32.const 3))) (f64.const 4)))
              (local.set $weights (i32.const 4))
              ;; left
              (if (local.get $active_x) (then
              (local.set $bits (i32.load16_u (i32.add (local.get $center) (i32.const -2))))
              (if (i32.le_u (i32.and (local.get $bits) (i32.const 0x7fff)) (i32.const 0x7c00)) (then
                (local.set $sum (f64.add (local.get $sum) (f64.mul (f64.load (i32.shl (local.get $bits) (i32.const 3))) (f64.const 2))))
                (local.set $weights (i32.add (local.get $weights) (i32.const 2)))))
              ))
              ;; right
              (if (local.get $active_x) (then
              (local.set $bits (i32.load16_u (i32.add (local.get $center) (i32.const 2))))
              (if (i32.le_u (i32.and (local.get $bits) (i32.const 0x7fff)) (i32.const 0x7c00)) (then
                (local.set $sum (f64.add (local.get $sum) (f64.mul (f64.load (i32.shl (local.get $bits) (i32.const 3))) (f64.const 2))))
                (local.set $weights (i32.add (local.get $weights) (i32.const 2)))))
              ))
              ;; north
              (if (local.get $active_y) (then
              (local.set $bits (i32.load16_u (i32.add (local.get $center) (i32.mul (local.get $nx) (i32.const -2)))))
              (if (i32.le_u (i32.and (local.get $bits) (i32.const 0x7fff)) (i32.const 0x7c00)) (then
                (local.set $sum (f64.add (local.get $sum) (f64.mul (f64.load (i32.shl (local.get $bits) (i32.const 3))) (f64.const 2))))
                (local.set $weights (i32.add (local.get $weights) (i32.const 2)))))
              ))
              ;; south
              (if (local.get $active_y) (then
              (local.set $bits (i32.load16_u (i32.add (local.get $center) (i32.mul (local.get $nx) (i32.const 2)))))
              (if (i32.le_u (i32.and (local.get $bits) (i32.const 0x7fff)) (i32.const 0x7c00)) (then
                (local.set $sum (f64.add (local.get $sum) (f64.mul (f64.load (i32.shl (local.get $bits) (i32.const 3))) (f64.const 2))))
                (local.set $weights (i32.add (local.get $weights) (i32.const 2)))))
              ))
              ;; northwest
              (if (i32.and (local.get $active_x) (local.get $active_y)) (then
              (local.set $bits (i32.load16_u (i32.add (local.get $center) (i32.sub (i32.mul (local.get $nx) (i32.const -2)) (i32.const 2)))))
              (if (i32.le_u (i32.and (local.get $bits) (i32.const 0x7fff)) (i32.const 0x7c00)) (then
                (local.set $sum (f64.add (local.get $sum) (f64.load (i32.shl (local.get $bits) (i32.const 3)))))
                (local.set $weights (i32.add (local.get $weights) (i32.const 1)))))
              ))
              ;; northeast
              (if (i32.and (local.get $active_x) (local.get $active_y)) (then
              (local.set $bits (i32.load16_u (i32.add (local.get $center) (i32.add (i32.mul (local.get $nx) (i32.const -2)) (i32.const 2)))))
              (if (i32.le_u (i32.and (local.get $bits) (i32.const 0x7fff)) (i32.const 0x7c00)) (then
                (local.set $sum (f64.add (local.get $sum) (f64.load (i32.shl (local.get $bits) (i32.const 3)))))
                (local.set $weights (i32.add (local.get $weights) (i32.const 1)))))
              ))
              ;; southwest
              (if (i32.and (local.get $active_x) (local.get $active_y)) (then
              (local.set $bits (i32.load16_u (i32.add (local.get $center) (i32.sub (i32.mul (local.get $nx) (i32.const 2)) (i32.const 2)))))
              (if (i32.le_u (i32.and (local.get $bits) (i32.const 0x7fff)) (i32.const 0x7c00)) (then
                (local.set $sum (f64.add (local.get $sum) (f64.load (i32.shl (local.get $bits) (i32.const 3)))))
                (local.set $weights (i32.add (local.get $weights) (i32.const 1)))))
              ))
              ;; southeast
              (if (i32.and (local.get $active_x) (local.get $active_y)) (then
              (local.set $bits (i32.load16_u (i32.add (local.get $center) (i32.add (i32.mul (local.get $nx) (i32.const 2)) (i32.const 2)))))
              (if (i32.le_u (i32.and (local.get $bits) (i32.const 0x7fff)) (i32.const 0x7c00)) (then
                (local.set $sum (f64.add (local.get $sum) (f64.load (i32.shl (local.get $bits) (i32.const 3)))))
                (local.set $weights (i32.add (local.get $weights) (i32.const 1)))))
              ))
              (i32.store16 (i32.add (local.get $tmp) (i32.mul (local.get $index) (i32.const 2)))
                (call $half_bits (f64.div (local.get $sum) (f64.convert_i32_u (local.get $weights)))))))
          (local.set $x (i32.add (local.get $x) (i32.const 1)))
          (br $cols)))
        (local.set $y (i32.add (local.get $y) (i32.const 1)))
        (br $rows)))
      (local.set $swap (local.get $src))
      (local.set $src (local.get $tmp))
      (local.set $tmp (local.get $swap))
      (local.set $pass (i32.add (local.get $pass) (i32.const 1)))
      (br $pass_loop)))
    (local.get $src)
  )

  ;; Gaussian: one horizontal and one vertical convolution. Intermediate
  ;; normalized means and valid-weight coverage are half-precision grids.
  (func (export "gaussian") (param $src i32) (param $means i32) (param $coverage i32) (param $out i32)
    (param $nx i32) (param $ny i32) (param $wx i32) (param $rx i32) (param $wy i32) (param $ry i32)
    (param $missing i32) (result i32)
    (local $size i32) (local $index i32) (local $x i32) (local $y i32)
    (local $offset i32) (local $coordinate i32) (local $sample i32) (local $bits i32)
    (local $sum f64) (local $denom f64) (local $weight f64)
    (call $ensure_lookup)
    (local.set $size (i32.mul (local.get $nx) (local.get $ny)))
    (block $clean_done (loop $clean
      (br_if $clean_done (i32.ge_u (local.get $index) (local.get $size)))
      (local.set $sample (i32.add (local.get $src) (i32.shl (local.get $index) (i32.const 1))))
      (if (i32.eq (i32.load16_u (local.get $sample)) (local.get $missing))
        (then (i32.store16 (local.get $sample) (i32.const 0x7e00))))
      (local.set $index (i32.add (local.get $index) (i32.const 1)))
      (br $clean)))
    (memory.copy (local.get $out) (local.get $src) (i32.shl (local.get $size) (i32.const 1)))
    (local.set $y (i32.const 0))
    (block $horizontal_done (loop $horizontal_rows
      (br_if $horizontal_done (i32.ge_u (local.get $y) (local.get $ny)))
      (local.set $x (i32.const 0))
      (block $row_done (loop $horizontal_cols
        (br_if $row_done (i32.ge_u (local.get $x) (local.get $nx)))
        (local.set $index (i32.add (i32.mul (local.get $y) (local.get $nx)) (local.get $x)))
        (local.set $sum (f64.const 0)) (local.set $denom (f64.const 0))
        (local.set $offset (i32.sub (i32.const 0) (local.get $rx)))
        (loop $horizontal_neighbors
          (local.set $coordinate (i32.add (local.get $x) (local.get $offset)))
          (if (i32.lt_u (local.get $coordinate) (local.get $nx)) (then
            (local.set $bits (i32.load16_u (i32.add (local.get $src)
              (i32.shl (i32.add (local.get $index) (local.get $offset)) (i32.const 1)))))
            (if (i32.le_u (i32.and (local.get $bits) (i32.const 0x7fff)) (i32.const 0x7c00)) (then
              (local.set $weight (f64.load (i32.add (local.get $wx)
                (i32.shl (i32.add (local.get $offset) (local.get $rx)) (i32.const 3)))))
              (local.set $sum (f64.add (local.get $sum)
                (f64.mul (local.get $weight) (f64.load (i32.shl (local.get $bits) (i32.const 3))))))
              (local.set $denom (f64.add (local.get $denom) (local.get $weight)))))
          ))
          (local.set $offset (i32.add (local.get $offset) (i32.const 1)))
          (br_if $horizontal_neighbors (i32.le_s (local.get $offset) (local.get $rx))))
        (i32.store16 (i32.add (local.get $means) (i32.shl (local.get $index) (i32.const 1)))
          (if (result i32) (f64.gt (local.get $denom) (f64.const 0))
            (then (call $half_bits (f64.div (local.get $sum) (local.get $denom)))) (else (i32.const 0x7e00))))
        (i32.store16 (i32.add (local.get $coverage) (i32.shl (local.get $index) (i32.const 1))) (call $half_bits (local.get $denom)))
        (local.set $x (i32.add (local.get $x) (i32.const 1)))
        (br $horizontal_cols)))
      (local.set $y (i32.add (local.get $y) (i32.const 1)))
      (br $horizontal_rows)))
    (local.set $y (i32.const 1))
    (block $vertical_done (loop $vertical_rows
      (br_if $vertical_done (i32.ge_s (local.get $y) (i32.sub (local.get $ny) (i32.const 1))))
      (local.set $x (i32.const 1))
      (block $column_done (loop $vertical_cols
        (br_if $column_done (i32.ge_s (local.get $x) (i32.sub (local.get $nx) (i32.const 1))))
        (local.set $index (i32.add (i32.mul (local.get $y) (local.get $nx)) (local.get $x)))
        (local.set $bits (i32.load16_u (i32.add (local.get $src) (i32.shl (local.get $index) (i32.const 1)))))
        (if (i32.le_u (i32.and (local.get $bits) (i32.const 0x7fff)) (i32.const 0x7c00)) (then
          (local.set $sum (f64.const 0)) (local.set $denom (f64.const 0))
          (local.set $offset (i32.sub (i32.const 0) (local.get $ry)))
          (loop $vertical_neighbors
            (local.set $coordinate (i32.add (local.get $y) (local.get $offset)))
            (if (i32.lt_u (local.get $coordinate) (local.get $ny)) (then
              (local.set $sample (i32.shl (i32.add (local.get $index) (i32.mul (local.get $offset) (local.get $nx))) (i32.const 1)))
              (local.set $bits (i32.load16_u (i32.add (local.get $coverage) (local.get $sample))))
              (local.set $weight (f64.mul (f64.load (i32.shl (local.get $bits) (i32.const 3)))
                (f64.load (i32.add (local.get $wy) (i32.shl (i32.add (local.get $offset) (local.get $ry)) (i32.const 3))))))
              (local.set $bits (i32.load16_u (i32.add (local.get $means) (local.get $sample))))
              (if (i32.and (f64.gt (local.get $weight) (f64.const 0))
                (i32.le_u (i32.and (local.get $bits) (i32.const 0x7fff)) (i32.const 0x7c00))) (then
                (local.set $sum (f64.add (local.get $sum)
                  (f64.mul (local.get $weight) (f64.load (i32.shl (local.get $bits) (i32.const 3))))))
                (local.set $denom (f64.add (local.get $denom) (local.get $weight)))))
            ))
            (local.set $offset (i32.add (local.get $offset) (i32.const 1)))
            (br_if $vertical_neighbors (i32.le_s (local.get $offset) (local.get $ry))))
          (i32.store16 (i32.add (local.get $out) (i32.shl (local.get $index) (i32.const 1)))
            (if (result i32) (f64.gt (local.get $denom) (f64.const 0))
              (then (call $half_bits (f64.div (local.get $sum) (local.get $denom)))) (else (i32.const 0x7e00))))
        ))
        (local.set $x (i32.add (local.get $x) (i32.const 1)))
        (br $vertical_cols)))
      (local.set $y (i32.add (local.get $y) (i32.const 1)))
      (br $vertical_rows)))
    (local.get $out)
  )
)
